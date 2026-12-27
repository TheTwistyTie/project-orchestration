# Building Horizon Studio 0.2.0-beta.12

Use a fresh, disposable checkout. The release preparation step changes source strings, the Electron identity and web assets in that checkout. The development checkout keeps its existing profile and test fixtures.

1. Install the locked workspace dependencies with pnpm 12.26 and Node 26. Use Electron 44.12.2 for the target platform. Verify the Electron archive against the checksums in the locked electron package.
2. From the repository root run `python horizon/prepare.py`. Run `vp pack` in apps/desktop and apps/server, then `vp build` in apps/web. Do not inject production hosted-service credentials.
3. Run `python horizon/stage.py` from the root. It creates a new sibling folder named hz-stage3. This is the shared JavaScript payload, without installed dependencies or user state. Keep separate copies for the two targets.
4. On each platform run `python3 horizon/deps.py <checkout> <staged-app>` with the platform-native dependency tree. Run `node horizon/labels.cjs <staged-app> <absolute-path-to-acorn.js>` with Acorn 8.16 from the lockfile to apply the remaining display labels in compiled translations. Preserve the included licenses.

## Windows x64

Copy the stock Electron distribution to an empty Horizon Studio directory without resources/default_app.asar. Rename electron.exe to Horizon Studio.exe. Run `node horizon/windows.cjs "<full-path-to-executable>"` from the checkout to set its icon and file information. Copy icon.ico and icon.png from this folder into resources. Put the prepared staged app at resources/app. Zip the entire Horizon Studio folder, keeping the executable beside its resources.

## macOS Apple silicon

Use a Mac with full Xcode and an unlocked login keychain. Install a Developer ID Application certificate with its private key. If several identities are installed, set HORIZON_SIGN_IDENTITY to the desired SHA-1 fingerprint from `security find-identity -v -p codesigning`. Set DEVELOPER_DIR if Xcode is outside /Applications.

Once per signing account, run `xcrun notarytool store-credentials HorizonStudio` interactively on the Mac. Supply an App Store Connect key or an app-specific password. Set HORIZON_NOTARY_PROFILE to use a different saved profile. Keep credentials out of scripts and source control.

In a fresh directory, place hz-stage3 and icon.png. Extract the verified Apple silicon Electron archive into ElectronRuntime using ditto. Run `bash /path/to/horizon/macos.sh` from that directory. Keep macos-release.py alongside macos.sh. It signs nested binaries first, verifies Developer ID, team, timestamp and hardened runtime, submits to Apple, staples the ticket and checks the extracted ZIP with Gatekeeper. Only a verified ZIP is moved into the release directory. Never distribute the staging app directly.

If interrupted after signing, run `python3 /path/to/horizon/macos-release.py resume` in the same directory. Preserve submission.json to reuse the Apple request. If the connection failed during submission before a receipt was written, check notarytool history before submitting again. For a rejection, inspect notary-log.json and rebuild in a fresh directory. The verify action checks signatures only.

## Before publication

Launch both apps with empty profiles. Verify the window, local backend, project gallery and branding. Check the archives for profile data, verify ZIP integrity and generate SHA-256 checksums. Use manual updates only. The compatibility protocol, agent tool identifiers and license notices retain their original names.

## Built-in link monitoring

The desktop boot entry starts one Node worker thread after Electron is ready. It reads the local peer registry in read-only mode, probes saved origins every 15 seconds and rechecks on wake. The main process delivers native notifications after three consecutive misses and again on recovery. Expired links require pairing again. A matching environment ID demonstrates reachability only. It does not verify access to tasks.

On Windows, an existing two-way OpenSSH bridge can be configured with a private managed-tunnel.json in the profile userdata directory. Its fields are local and peer environment IDs, host (user@host), and numeric forward, reverse and service ports. The forward must match a registered loopback origin. The worker uses strict SSH host checking and batch authentication. It checks the reverse path through the same SSH session using curl on the Mac. Only the worker's own child can be recycled. Never ship local configuration with a build.

While Horizon is running, connection-health.json in userdata records the process ID, worker thread ID, last check, peer states and optional SSH child PID. This is a diagnostic snapshot and can remain after exit. Monitoring ends when Horizon quits. No Python service, LaunchAgent or Startup shortcut is required. Run node --test horizon/connection.test.cjs to exercise the monitor logic.
