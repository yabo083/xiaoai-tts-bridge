"""Xiaomi account login with backend-driven SMS verification (2FA).

Why this exists: when Xiaomi flags a new-device login it returns a securityStatus +
notificationUrl and an EMPTY location, so miservice's built-in login() can't finish.
The official verification page redirects to a fixed callback (api2.mina.mi.com/sts)
whose token lands on a xiaomi-owned domain — a localhost WebUI can't read it across
origins. So we drive the whole verification from the backend in ONE aiohttp session:
list options -> send SMS -> submit the code the user types into our WebUI -> finalize
-> re-login for all SIDs (now the deviceId is trusted) and collect tokens.

Verification is bound to the deviceId, so we pin a stable, persisted deviceId; once a
user verifies once, later logins on the same id succeed without re-verifying.
"""
import base64
import hashlib
import json
import logging
import os
import random
import re
import string
import time
from pathlib import Path
from urllib import parse

import aiohttp

logger = logging.getLogger(__name__)

# Service IDs we need tokens for: micoapi = speaker (MiNA), xiaomiio = Mi Home devices (MiIO).
SIDS = ("micoapi", "xiaomiio")
_UA = "Mozilla/5.0 (iPhone; CPU iPhone OS 14_4 like Mac OS X) AppleWebKit/605.1.15"
_PREFIX = "&&&START&&&"

DEVICE_ID_FILE = Path(os.environ.get("MI_TOKEN_DIR", "/data")) / ".mi-device-id"


def random_device_id() -> str:
    return "".join(random.sample(string.ascii_letters + string.digits, 16)).upper()


def stable_device_id() -> str:
    """A deviceId that persists across restarts. Xiaomi security verification is bound
    to the deviceId, so reusing the same one means a user only verifies ONCE; a fresh
    random id every attempt would force re-verification forever."""
    try:
        existing = DEVICE_ID_FILE.read_text().strip()
        if existing:
            return existing
    except OSError:
        pass
    new_id = random_device_id()
    try:
        DEVICE_ID_FILE.parent.mkdir(parents=True, exist_ok=True)
        DEVICE_ID_FILE.write_text(new_id)
    except OSError:
        logger.warning("could not persist deviceId to %s", DEVICE_ID_FILE)
    return new_id


def _unwrap(text: str) -> dict:
    """Xiaomi JSON responses are prefixed with &&&START&&& to defeat JSON hijacking."""
    if text.startswith(_PREFIX):
        text = text[len(_PREFIX):]
    return json.loads(text)


class XiaomiAuthenticator:
    """Stateless login helper pinned to a deviceId, reusing a caller-provided session."""

    def __init__(self, session: aiohttp.ClientSession, device_id: str | None = None):
        self.session = session
        self.device_id = device_id or stable_device_id()

    def _cookies(self) -> dict:
        return {"sdkVersion": "3.9", "deviceId": self.device_id, "passToken": ""}

    async def _service_login(self, sid: str) -> dict:
        url = f"https://account.xiaomi.com/pass/serviceLogin?sid={sid}&_json=true"
        async with self.session.get(url, cookies=self._cookies(), headers={"User-Agent": _UA}, ssl=False) as r:
            raw = await r.read()
        return json.loads(raw[11:])

    async def _login_auth2(self, first: dict, user: str, password: str) -> dict:
        data = {
            "_json": "true",
            "qs": first["qs"],
            "sid": first["sid"],
            "_sign": first["_sign"],
            "callback": first["callback"],
            "user": user,
            "hash": hashlib.md5(password.encode()).hexdigest().upper(),
        }
        url = "https://account.xiaomi.com/pass/serviceLoginAuth2"
        async with self.session.post(url, data=data, cookies=self._cookies(), headers={"User-Agent": _UA}, ssl=False) as r:
            raw = await r.read()
        return json.loads(raw[11:])

    async def _service_token(self, location: str, nonce, ssecurity: str) -> str:
        nsec = "nonce=" + str(nonce) + "&" + ssecurity
        client_sign = base64.b64encode(hashlib.sha1(nsec.encode()).digest()).decode()
        async with self.session.get(location + "&clientSign=" + parse.quote(client_sign), ssl=False) as r:
            cookie = r.cookies.get("serviceToken")
            if cookie is None:
                raise RuntimeError(await r.text())
            return cookie.value

    async def _login_one(self, sid: str, user: str, password: str) -> dict:
        first = await self._service_login(sid)
        resp = await self._login_auth2(first, user, password)
        code = resp.get("code")
        if code != 0:
            desc = resp.get("desc") or resp.get("description") or f"code={code}"
            return {"status": "error", "error": desc}
        if resp.get("notificationUrl") and resp.get("securityStatus"):
            return {"status": "need_verify", "verify_url": resp["notificationUrl"]}
        if "ssecurity" not in resp or not resp.get("location"):
            if resp.get("notificationUrl"):
                return {"status": "need_verify", "verify_url": resp["notificationUrl"]}
            return {"status": "error", "error": "登录响应缺少 token 字段，可能需要安全验证"}
        service_token = await self._service_token(resp["location"], resp.get("nonce"), resp["ssecurity"])
        return {
            "status": "ok",
            "userId": str(resp["userId"]),
            "passToken": resp["passToken"],
            "ssecurity": resp["ssecurity"],
            "serviceToken": service_token,
        }

    async def login(self, user: str, password: str) -> dict:
        """Log in for all required SIDs. Returns:
        {"status":"ok","token":{...}} | {"status":"need_verify","verify_url":...} | {"status":"error","error":...}
        """
        token: dict = {"deviceId": self.device_id}
        for sid in SIDS:
            res = await self._login_one(sid, user, password)
            if res["status"] != "ok":
                return res
            token["userId"] = res["userId"]
            token["passToken"] = res["passToken"]
            token[sid] = [res["ssecurity"], res["serviceToken"]]
        return {"status": "ok", "token": token}


class LoginFlow:
    """Stateful login that keeps ONE aiohttp session alive across the SMS-verification
    window, so the whole 2FA dance happens server-side on a single session/deviceId."""

    def __init__(self, *, device_id: str | None = None, trust_env: bool = False):
        self.device_id = device_id or stable_device_id()
        self.trust_env = trust_env
        self.session: aiohttp.ClientSession | None = None
        self.auth: XiaomiAuthenticator | None = None
        self.user = ""
        self.password = ""
        self.context = ""
        self.verify_sid = "micoapi"
        self.masked_phone = ""

    async def _ensure_session(self):
        if self.session is None:
            self.session = aiohttp.ClientSession(
                trust_env=self.trust_env, cookie_jar=aiohttp.CookieJar(unsafe=True)
            )
            self.auth = XiaomiAuthenticator(self.session, self.device_id)
        return self.session

    async def close(self):
        if self.session is not None:
            try:
                await self.session.close()
            except Exception:
                logger.warning("error closing login session", exc_info=True)
            self.session = None
            self.auth = None

    async def begin(self, user: str, password: str) -> dict:
        """Attempt login. Returns {status: ok, token} | {status: need_verify, phone} | {status: error}."""
        self.user, self.password = user, password
        await self._ensure_session()
        result = await self.auth.login(user, password)
        if result["status"] == "need_verify":
            try:
                await self._prepare_verification(result["verify_url"])
            except Exception as exc:
                await self.close()
                return {"status": "error", "error": f"无法发起验证：{exc}"}
            return {"status": "need_verify", "phone": self.masked_phone}
        await self.close()
        return result

    async def _prepare_verification(self, verify_url: str):
        m = re.search(r"context=([^&]+)", verify_url)
        s = re.search(r"sid=([^&]+)", verify_url)
        self.context = m.group(1) if m else ""
        self.verify_sid = s.group(1) if s else "micoapi"
        # Open notificationUrl (authStart) to establish the identity session cookies (ick, etc).
        async with self.session.get(verify_url, headers={"User-Agent": _UA}, ssl=False) as r:
            await r.read()
        lst = await self._identity_list()
        self.masked_phone = lst.get("maskedUserId") or lst.get("maskPhone") or lst.get("phone") or ""

    async def _identity_list(self) -> dict:
        url = "https://account.xiaomi.com/identity/list"
        params = {"sid": self.verify_sid, "context": self.context, "_locale": "zh_CN"}
        async with self.session.get(url, params=params, headers={"User-Agent": _UA}, ssl=False) as r:
            return _unwrap(await r.text())

    def _ick(self) -> str:
        c = self.session.cookie_jar.filter_cookies("https://account.xiaomi.com")
        morsel = c.get("ick")
        return morsel.value if morsel else ""

    async def send_code(self) -> dict:
        """Send the SMS verification code to the account's bound phone.

        Parameter shape mirrors PiotrMachowski/Xiaomi-cloud-tokens-extractor: query string
        carries _dc/sid/context/mask/_locale, the form body carries retry/icode/_json/ick.
        """
        if self.session is None or not self.context:
            return {"status": "error", "error": "登录会话已失效，请重新发起登录"}
        url = "https://account.xiaomi.com/identity/auth/sendPhoneTicket"
        params = {
            "_dc": str(int(time.time() * 1000)),
            "sid": self.verify_sid,
            "context": self.context,
            "mask": "0",
            "_locale": "zh_CN",
        }
        data = {"retry": "0", "icode": "", "_json": "true", "ick": self._ick()}
        async with self.session.post(url, params=params, data=data,
                                     headers={"User-Agent": _UA}, ssl=False) as r:
            j = _unwrap(await r.text())
        if j.get("code") != 0:
            return {"status": "error", "error": j.get("desc") or j.get("description") or "发送验证码失败"}
        return {"status": "sent", "wait": (j.get("data") or {}).get("wt", 60)}

    async def submit_code(self, code: str) -> dict:
        """Submit the SMS code, then walk the finish chain to extract the verified
        SID's token directly. Verifying makes the deviceId trusted, so the remaining
        SID is fetched with a normal (no-verify) login."""
        if self.session is None or not self.context:
            return {"status": "error", "error": "登录会话已失效，请重新发起登录"}
        url = "https://account.xiaomi.com/identity/auth/verifyPhone"
        params = {
            "_flag": "8",
            "_json": "true",
            "sid": self.verify_sid,
            "context": self.context,
            "mask": "0",
            "_locale": "zh_CN",
        }
        data = {"_flag": "8", "ticket": code, "trust": "true", "_json": "true", "ick": self._ick()}
        async with self.session.post(url, params=params, data=data,
                                     headers={"User-Agent": _UA}, ssl=False) as r:
            text = await r.text()
        try:
            j = _unwrap(text)
        except json.JSONDecodeError:
            j = {}
        if j and j.get("code") not in (0, None):
            return {"status": "error", "error": j.get("desc") or j.get("description") or "验证码错误"}

        finish_loc = j.get("location") if j else None
        try:
            verified = await self._finish_verified_sid(finish_loc)
        except Exception as exc:
            logger.warning("verification finish chain failed", exc_info=True)
            await self.close()
            return {"status": "error", "error": f"验证完成阶段失败：{exc}"}
        if verified is None:
            await self.close()
            return {"status": "error", "error": "验证后未能获取服务令牌，请重试"}

        token = {
            "deviceId": self.device_id,
            "userId": verified["userId"],
            "passToken": verified["passToken"],
            self.verify_sid: [verified["ssecurity"], verified["serviceToken"]],
        }
        # The deviceId is now trusted; fetch any remaining SIDs with a plain login.
        for sid in SIDS:
            if sid in token:
                continue
            res = await self.auth._login_one(sid, self.user, self.password)
            if res.get("status") == "ok":
                token[sid] = [res["ssecurity"], res["serviceToken"]]
                token["passToken"] = res["passToken"]
            else:
                logger.warning("post-verify login for sid=%s returned %s", sid, res.get("status"))

        await self.close()
        return {"status": "ok", "token": token}

    async def _finish_verified_sid(self, finish_loc: str | None) -> dict | None:
        """Walk result/check -> serviceLoginAuth2/end, capturing ssecurity/nonce from the
        'extension-pragma' header, then sign + visit the STS url to set serviceToken.
        Returns {userId, passToken, ssecurity, serviceToken} for self.verify_sid."""
        if not finish_loc:
            params = {"sid": self.verify_sid, "context": self.context, "_locale": "zh_CN"}
            async with self.session.get("https://account.xiaomi.com/identity/result/check",
                                        params=params, headers={"User-Agent": _UA},
                                        ssl=False, allow_redirects=False) as r:
                finish_loc = r.headers.get("Location")

        ssecurity = nonce = sts_url = None
        user_id = pass_token = None
        hops = 0
        while finish_loc and hops < 8:
            hops += 1
            async with self.session.get(finish_loc, headers={"User-Agent": _UA},
                                        ssl=False, allow_redirects=False) as r:
                ext = r.headers.get("extension-pragma")
                if ext:
                    try:
                        ep = json.loads(ext)
                        ssecurity = ssecurity or ep.get("ssecurity")
                        nonce = nonce if nonce is not None else ep.get("nonce")
                    except json.JSONDecodeError:
                        pass
                # passToken / userId cookies get set somewhere along this chain.
                jar = self.session.cookie_jar.filter_cookies("https://account.xiaomi.com")
                if jar.get("passToken"):
                    pass_token = jar["passToken"].value
                if jar.get("userId"):
                    user_id = jar["userId"].value
                loc = r.headers.get("Location")
                await r.read()
            if loc and "/sts" in parse.urlparse(loc).path:
                sts_url = loc
                break
            if not loc or loc == finish_loc:
                break
            finish_loc = loc

        if not ssecurity or not sts_url:
            return None
        service_token = await self._sign_and_get_sts(sts_url, nonce, ssecurity)
        if not service_token:
            return None

        # Fall back to the externalId captured during identity/list if no userId cookie.
        user_id = user_id or self.user
        return {
            "userId": str(user_id),
            "passToken": pass_token or "",
            "ssecurity": ssecurity,
            "serviceToken": service_token,
        }

    async def _sign_and_get_sts(self, sts_url: str, nonce, ssecurity: str) -> str | None:
        """The STS callback needs a clientSign derived from nonce + ssecurity; without it
        the endpoint returns 401 (the ticket=0&pwd=1 case)."""
        if nonce is not None:
            nsec = "nonce=" + str(nonce) + "&" + ssecurity
            client_sign = base64.b64encode(hashlib.sha1(nsec.encode()).digest()).decode()
            sep = "&" if "?" in sts_url else "?"
            sts_url = sts_url + sep + "clientSign=" + parse.quote(client_sign)
        async with self.session.get(sts_url, headers={"User-Agent": _UA}, ssl=False,
                                    allow_redirects=True) as r:
            cookie = r.cookies.get("serviceToken")
            if cookie:
                return cookie.value
            for host in ("https://api2.mina.mi.com", "https://api.io.mi.com", "https://sts.api.io.mi.com"):
                jar = self.session.cookie_jar.filter_cookies(host)
                if jar.get("serviceToken"):
                    return jar["serviceToken"].value
        return None


def write_token_files(token: dict, *paths: Path):
    """Persist a logged-in token dict to one or more MiTokenStore-compatible files."""
    payload = json.dumps(token, indent=2)
    for p in paths:
        p.parent.mkdir(parents=True, exist_ok=True)
        p.write_text(payload)
