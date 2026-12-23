# Building Horizon Studio 0.2.0-beta.2

Use a fresh, disposable checkout. The release preparation step changes source strings, the Electron identity and web assets in that checkout. The development checkout keeps its existing profile and test fixtures.

1. Install the locked workspace dependencies with pnpm 12.26 and Node 26. Use Electron 44.12.2 for the target platform. Verify the Electron archive against the checksums in the locked electron package.
2. From the repository root run `python horizon/prepare.py`. Run `vp pack` in apps/desktop and apps/server, then `vp build` in apps/web. Do not inject production hosted-service credentials.
3. Run `python horizon/stage.py` from the root. It creates a new sibling folder named hz-stage2. This is the shared JavaScript payload, without installed dependencies or user state. Keep separate copies for the two targets.
4. On each platform run `python3 horizon/deps.py <checkout> <staged-app>` with the platform-native dependency tree. Run `node horizon/labels.cjs <staged-app> <absolute-path-to-acorn.js>` with Acorn 8.16 from the lockfile to apply the remaining display labels in compiled translations. Preserve the included licenses.

## Windows x64

Copy the stock Electron distribution to an empty Horizon Studio directory without resources/default_app.asar. Rename electron.exe to Horizon Studio.exe. Run `node horizon/windows.cjs "<full-path-to-executable>"` from the checkout to set its icon and file information. Copy icon.ico and icon.png from this folder into resources. Put the prepared staged app at resources/app. Zip the entire Horizon Studio folder, keeping the executable beside its resources.

## macOS Apple silicon

Place the prepared hz-stage2 folder, icon.png and macos.sh in a fresh working directory. Extract the verified darwin-arm64 Electron archive into ElectronRuntime using ditto. Run `bash macos.sh` there. The script creates an ad hoc signed bundle. Verify with `codesign --verify --deep --strict "Horizon Studio.app"`. Archive with `ditto -c -k --sequesterRsrc --keepParent "Horizon Studio.app" Horizon-Studio-0.2.0-beta.2-mac-arm64.zip`. This build is not notarized.

## Before publication

Launch both apps with empty profiles. Verify the window, local backend, project gallery and branding. Check the archives for profile data, verify ZIP integrity and generate SHA-256 checksums. Use manual updates only. The compatibility protocol, agent tool identifiers and license notices retain their original names.
