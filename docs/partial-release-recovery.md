# Recovering a partially successful store deployment

The manual [Deploy iOS](../.github/workflows/deploy-ios.yml) and [Deploy Android](../.github/workflows/deploy-android.yml) workflows release each platform separately. To release both, dispatch iOS first and start Android only after it succeeds; nothing enforces that order. Uploads to App Store Connect and Google Play are external operations: GitHub cannot roll them back if a later step fails.

## If iOS succeeded and Android failed

1. Open the **Deploy iOS** run and verify **Ship iOS** completed successfully. Open the **Deploy Android** run and inspect **Ship Android** to determine whether its **Ship Android** upload step actually succeeded. A failed *post-upload* version-bump or tagging step is not evidence that the store upload failed.
2. Check App Store Connect and Google Play Console for the uploaded build and release state. In particular, verify the Android version code before retrying; do not assume a failed GitHub job means Google Play did not receive the artifact.
3. If Android still needs deployment, manually dispatch **Deploy Android** with:
   - `deploy_ref:` the **exact commit SHA** from the original release (or its immutable release tag). Do not use a moving branch name unless you intentionally want newer code.
   - `android_track:` the originally intended Play track.
   - `production_confirmation: PRODUCTION` **only** when the track is `production`.
4. Inspect the new Android-only run. It runs Android's Play version-code validation, and then upload. Verify the resulting version code in Play Console.
5. If Android had already uploaded successfully but the workflow failed during its version-bump PR or release-tag step, **do not blindly redeploy**. First reconcile `app.json` / the Android Gradle version code on `main` with the store, and inspect the existing bump PR and GitHub Release. A rerun can create an unnecessary new build.

## If iOS failed

- Check whether the IPA was actually uploaded to App Store Connect before the failure (for example, a post-upload polling timeout).
- If it was uploaded, confirm its processing state and the iOS build number before triggering a new deployment.
- If Android has not been deployed yet, the Android-only recovery procedure above is available **after** the iOS outcome is understood.
- For an iOS-only retry, dispatch **Deploy iOS** with the original commit SHA; confirm the target (`testflight` or `production`) and supply `production_confirmation: PRODUCTION` for production.

## Safety notes

- Do not dispatch **Deploy iOS** merely to retry Android; it will build and upload iOS again.
- The workflow's iOS build-number and Android version-code checks query their respective stores, but they do not make an upload transaction atomic or guarantee that a rerun is idempotent.
- When the original deployment used `deploy_ref: main`, use its **resolved commit SHA** for an exact-source recovery. Version metadata may still be updated by the release scripts.
- Workflow-level concurrency serializes running releases but does not provide a durable FIFO queue; check pending runs before dispatching multiple releases.
- Production confirmation is an accidental-release safeguard, not a substitute for repository access controls or environment approvals.
