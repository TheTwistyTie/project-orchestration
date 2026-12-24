"""Release Horizon Studio from a fresh macOS staging directory. Never sign in place in Applications."""
import hashlib
import json
import os
from pathlib import Path
import plistlib
import re
import subprocess
import sys
import tempfile

app = Path("Horizon Studio.app")
frameworks = app / "Contents/Frameworks"
profile = os.getenv("HORIZON_NOTARY_PROFILE", "HorizonStudio")
magics = {bytes.fromhex(x) for x in ("feedface", "cefaedfe", "feedfacf", "cffaedfe",
                                    "cafebabe", "bebafeca", "cafebabf", "bfbafeca")}


def run(*args):
    return subprocess.check_output(args, stderr=subprocess.STDOUT, text=True)


def require(ok, message):
    if not ok:
        raise SystemExit(message)


def identity():
    lines = run("security", "find-identity", "-v", "-p", "codesigning")
    matches = re.findall(r'([A-F0-9]{40}) "Developer ID Application: .*?\(([A-Z0-9]{10})\)"', lines)
    selected = os.getenv("HORIZON_SIGN_IDENTITY")
    choices = [pair for pair in matches if not selected or pair[0] == selected.upper()]
    require(len(choices) == 1, "Need one valid Developer ID Application identity. Set HORIZON_SIGN_IDENTITY to its fingerprint.")
    return choices[0]


def binaries(root):
    for p in root.rglob("*"):
        if p.is_symlink() or not p.is_file():
            continue
        with p.open("rb") as f:
            if f.read(4) in magics:
                yield p


def sign(cert):
    with tempfile.TemporaryDirectory() as tmp:
        jit = Path(tmp) / "jit.plist"
        jit.write_bytes(plistlib.dumps({"com.apple.security.cs.allow-jit": True}))

        def seal(path, electron=False):
            args = ["--entitlements", jit] if electron else []
            run("codesign", "--force", "--sign", cert, "--options", "runtime",
                "--timestamp", *args, path)

        # The outer code signatures seal their nested binaries. Work inside out.
        for path in binaries(app):
            if path.parent.name == "MacOS" or path.parent.parent.name == "Versions":
                continue
            seal(path)
        for path in frameworks.glob("*.framework"):
            seal(path)
        for path in frameworks.glob("*.app"):
            seal(path, True)
        seal(app, True)


def verify(root, team):
    run("codesign", "--verify", "--deep", "--strict", root)
    files = list(binaries(root))
    require(root / "Contents/MacOS/Horizon Studio" in files, "Missing app executable")
    for path in files:
        run("codesign", "--verify", "--strict", path)
        details = run("codesign", "-dvvv", path)
        require("Authority=Developer ID Application:" in details and
                "TeamIdentifier=" + team in details and "Timestamp=" in details and
                "(runtime)" in details, f"Invalid release signature: {path}")
    print(f"Verified {len(files)} Developer ID signatures", flush=True)


def notarize(team):
    version = json.loads((app / "Contents/Resources/app/package.json").read_text())["version"]
    require(re.fullmatch(r"[0-9A-Za-z.-]+", version), "Invalid release version")
    release = Path(f"Horizon-Studio-{version}-mac-arm64.zip")
    require(not release.exists(), "Release archive already exists")
    receipt = Path("submission.json")
    auth = ["--keychain-profile", profile, "--output-format", "json"]
    digest = re.search(r"^CDHash=(.+)$", run("codesign", "-dvvv", app), re.M)[1]
    with tempfile.TemporaryDirectory(dir=".") as td:
        tmp = Path(td)
        if not receipt.exists():
            run("xcrun", "notarytool", "history", *auth)
            upload = tmp / "upload.zip"
            run("ditto", "-c", "-k", "--keepParent", app, upload)
            response = json.loads(run("xcrun", "notarytool", "submit", upload, *auth))
            receipt.write_text(json.dumps({"id": response["id"], "cdhash": digest}))
        entry = json.loads(receipt.read_text())
        require(entry["cdhash"] == digest, "Submission belongs to another build")
        request = entry["id"]
        print("Checking Apple submission", request, flush=True)
        result = json.loads(run("xcrun", "notarytool", "wait", request, *auth))
        if result["status"] != "Accepted":
            run("xcrun", "notarytool", "log", request, "notary-log.json", "--keychain-profile", profile)
            raise SystemExit("Apple did not accept the build. See notary-log.json.")
        run("xcrun", "stapler", "staple", app)
        archive = tmp / release.name
        run("ditto", "-c", "-k", "--sequesterRsrc", "--keepParent", app, archive)
        run("ditto", "-xk", archive, tmp / "verify")
        extracted = tmp / "verify" / app
        verify(extracted, team)
        run("xcrun", "stapler", "validate", extracted)
        run("spctl", "--assess", "--type", "execute", "--verbose=4", extracted)
        archive.rename(release)
        print("Verified release", release, hashlib.sha256(release.read_bytes()).hexdigest())


if __name__ == "__main__":
    try:
        mode = sys.argv[1] if len(sys.argv) == 2 else "release"
        require(mode in ("release", "verify", "resume", "sign"), "Unknown action")
        cert, team = identity()
        if mode in ("release", "sign"):
            require(not Path("submission.json").exists(), "Already submitted. Use resume.")
            sign(cert)
        verify(app, team)
        if mode in ("release", "resume"):
            notarize(team)
    except subprocess.CalledProcessError as error:
        sys.exit(error.output or "Release command failed")
