# Release Runbook

## Publish AI Thing for Apple Silicon

Build locally on an Apple Silicon Mac with the [signing credentials](#apple-signing-and-notarization-macos) configured, workspace dependencies installed with `vp i --frozen-lockfile`, and GitHub CLI authenticated with release access to `egefeyzioglu/ai-thing`. Choose a stable version higher than the installed version and all previous releases.

```sh
# Build, notarize and verify locally. This leaves the artifacts under release/.
APPLE_KEYCHAIN_PROFILE=ai-thing vp run release:desktop 0.1.17

# Rebuild from a clean checkout of the current GitHub main commit and publish.
APPLE_KEYCHAIN_PROFILE=ai-thing vp run release:desktop 0.1.17 --publish
```

The publish command creates the tag and GitHub release. Leave the tag uncreated. The command uploads the DMG, update ZIP, blockmaps and `latest-mac.yml` to a draft before making it public. A retry stops if the tag or a matching draft already exists. Inspect any incomplete draft and remove it before rebuilding. The version applies to the bundled app and server without editing the checkout.

Install the first signed DMG manually on Macs without a configured feed. For the first upgrade test, keep that build in Applications, publish a higher version, then use Check for Updates, download and install. Confirm the app reopens at the new version with existing projects and threads intact.

### Apple signing and notarization (macOS)

AI Thing uses `org.begaydocrime.aithing` on macOS. Install a Developer ID Application certificate and its private key in the login keychain. Check that `security find-identity -v -p codesigning` lists it. Store notarization credentials once with `xcrun notarytool store-credentials ai-thing`.

Build a signed Apple Silicon DMG with `APPLE_KEYCHAIN_PROFILE=ai-thing vp run dist:desktop:dmg:arm64 --signed`. The packager notarizes the app before creating the DMG and ZIP under `release/`. Without notarization credentials, signing alone can succeed. Verify the installed app with `xcrun stapler validate "/Applications/AI Thing.app"` and `spctl --assess --type execute --verbose "/Applications/AI Thing.app"`.

Only set `T3CODE_MACOS_PROVISIONING_PROFILE` for passkey builds. It must point to an Associated Domains profile for the app. Set `T3CODE_APPLE_TEAM_ID` and either `T3CODE_CLERK_PASSKEY_RP_DOMAINS` or `T3CODE_CLERK_PUBLISHABLE_KEY` for those builds.
