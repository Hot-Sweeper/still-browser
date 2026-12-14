"""Repackages curl_cffi's official Android wheel to accept cffi 1.17.

curl_cffi 0.17 asks for cffi 2.1, but the newest cffi built for Android is
Chaquopy's 1.17.1. The wheel's compiled module works with it (checked: real
requests through SearXNG), so only the requirement changes. The result gets
build tag 1, so pip prefers it to the PyPI copy, and lands in android/wheels/.

    python3 android/tools/relax-curl-cffi-wheel.py
"""

import base64
import hashlib
import io
import pathlib
import urllib.request
import zipfile

VERSION = "0.17.0"
TAG = "cp313-cp313-android_24_arm64_v8a"
NAME = f"curl_cffi-{VERSION}-{TAG}.whl"
URL = f"https://files.pythonhosted.org/packages/{TAG.split('-')[0]}/c/curl_cffi/{NAME}"
OUT = pathlib.Path(__file__).resolve().parent.parent / "wheels" / f"curl_cffi-{VERSION}-1-{TAG}.whl"


def digest(data: bytes) -> str:
    return "sha256=" + base64.urlsafe_b64encode(hashlib.sha256(data).digest()).rstrip(b"=").decode()


def main() -> None:
    with urllib.request.urlopen(URL) as response:
        source = zipfile.ZipFile(io.BytesIO(response.read()))
    info = f"curl_cffi-{VERSION}.dist-info"
    files = {item.filename: source.read(item) for item in source.infolist() if not item.is_dir()}
    metadata = files[f"{info}/METADATA"].decode()
    assert "Requires-Dist: cffi>=2.1.1" in metadata, "curl_cffi's cffi requirement changed"
    files[f"{info}/METADATA"] = metadata.replace("Requires-Dist: cffi>=2.1.1", "Requires-Dist: cffi>=1.17").encode()
    files[f"{info}/WHEEL"] = files[f"{info}/WHEEL"].decode().replace("Tag:", "Build: 1\nTag:", 1).encode()
    record = f"{info}/RECORD"
    files[record] = "".join(
        f"{name},{digest(data)},{len(data)}\n" for name, data in files.items() if name != record
    ).encode() + f"{record},,\n".encode()
    OUT.parent.mkdir(exist_ok=True)
    with zipfile.ZipFile(OUT, "w", zipfile.ZIP_DEFLATED) as wheel:
        for name, data in files.items():
            wheel.writestr(name, data)
    print(OUT)


if __name__ == "__main__":
    main()
