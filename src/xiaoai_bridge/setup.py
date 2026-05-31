"""Setup helper: list devices and find your speaker's device ID.

Works with either MI_USER/MI_PASS or the WebUI-stored config (passToken).
"""
import asyncio
import sys


async def main():
    from .speaker import XiaoaiSpeaker

    speaker = XiaoaiSpeaker()
    try:
        devices = await speaker.list_devices()
    except Exception as exc:
        print(f"Error: {exc}")
        print("Configure credentials via the WebUI or set MI_USER/MI_PASS first.")
        sys.exit(1)
    finally:
        await speaker.reset()

    if not devices:
        print("No devices found. Check your Xiaomi account.")
        sys.exit(1)

    print(f"\nFound {len(devices)} device(s):\n")
    print(f"{'#':<4}{'Name':<20}{'Model':<20}{'Device ID'}")
    print("-" * 70)
    for i, d in enumerate(devices):
        print(f"{i:<4}{d['name']:<20}{d['model']:<20}{d['did']}")

    print("\n---")
    print("Find your speaker above and set MI_DID to its Device ID (or pick it in the WebUI).")


if __name__ == "__main__":
    asyncio.run(main())
