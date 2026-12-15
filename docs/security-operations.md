# Release and incident checklist

## Before the first release with these workflows

The repository owner configures the following in GitHub Settings. Environment declarations in a workflow do not set deployment restrictions or transfer existing secrets.

| Environment | Allowed refs | Approval and access |
| --- | --- | --- |
| `release-build` | Branch `main` and tags `v*` | Only the official build uses the Google desktop client settings and statistics signing configuration. |
| `release-signing` | Branch `main` and tags `v*` | Require a release owner to review the commit and build. Only this environment holds the updater signing key and password. |
| `production` | Tags `v*` only | Require a release owner to review the tag and attestations before the draft is created. No updater key. |

1. Keep the existing pull request checks on `main`. Restrict creation of version tags to release maintainers. Check that the selected commit is the reviewed merge on `main` before approving a run. Configure required reviewers on the last two environments. Enable prevention of self-review only if another maintainer can approve.
2. Configure `CALM_GOOGLE_CLIENT_ID`, `CALM_GOOGLE_CLIENT_SECRET` and `CALM_STATS_KEY` in `release-build`. Configure `TAURI_SIGNING_PRIVATE_KEY` and `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` in `release-signing`. Use the owner's protected originals. Keep unrelated variables, such as the MSIX identity, in their current scope.
3. Confirm recovery copies exist before retiring the corresponding repository-wide entries. Same-named repository secrets remain available outside environments until removed. Use a manual run on reviewed `main` to validate the final configuration without creating a release. Stop if the build, signature verification, inventory or either attestation fails.
4. Keep account recovery independent of the primary device. Enable MFA on GitHub, Google Cloud, Cloudflare and the Microsoft publishing account. Prefer passkeys or security keys where supported. Register a backup method and store recovery codes offline. Verify access from a second trusted device before retiring an existing method.
5. Keep an encrypted, independently accessible backup of the updater key and its password outside the repository and CI. Record the custodian and date of the last recovery exercise. Validate recovery with an isolated, unpublished test artifact and the released public key. Never attach key material to a ticket or build log.

## Routine checks

- Review weekly Dependabot pull requests for both npm projects, Cargo and GitHub Actions. Require normal CI and human review. Keep action revisions pinned. Check the repository's dependency alert settings separately. Version updates and alert delivery have separate controls.
- For a change to window permissions, check the feature in the affected window and run the desktop tests. Keep the shared event and theme grants separate from window movement, resizing and link opening.
- For a change to sign-in, review the exact consent scopes and the account status returned to the webview. Development and E2E use their own Google clients. The acceptance profile can use the release client. Only an official release profile sends usage statistics.
- For a telemetry change, confirm both event catalogs agree and run the Worker tests. Follow the [Worker rollout order](../analytics/README.md#deploying). Keep calendar content out of support material.

## Each release

1. Check the version, commit, test results and [acceptance steps](../README.md#releases). Review the environment prompts for this exact ref.
2. Inspect the signed Windows artifact and `calm-calendar.spdx.json`. This SPDX inventory covers desktop npm and Cargo build inputs, including development packages. It excludes the separately deployed Worker. It is not a byte-level list of code linked into each binary.
3. Verify the downloaded installers against the expected repository and tag with GitHub CLI. Repeat for each installer. For example, in PowerShell, with the actual installer path in `$file` and the version tag in `$tag`:

   ```powershell
   gh attestation verify $file --repo Guck111/calm-calendar --source-ref "refs/tags/$tag"
   gh attestation verify $file --repo Guck111/calm-calendar --source-ref "refs/tags/$tag" --predicate-type https://spdx.dev/Document/v2.3
   ```

4. Review the draft, test both upgrade paths and confirm settings and sign-in survive. Publish by hand only after approval. Microsoft Store submission remains separate.

## If something goes wrong

- The maintainer receiving a [private report](../SECURITY.md) records the affected versions, channel, time, impact and owner privately. Acknowledge receipt. Keep personal data and credentials out of the report.
- Pause publication and affected automation. Preserve relevant run IDs, commit IDs, artifact digests and access records. Identify affected releases and accounts. Coordinate changes with the account owner.
- For account access problems, use the provider's recovery process, revoke affected access and review maintainers, apps, environment approvals and recent deployments. For statistics configuration, coordinate the Worker and desktop rollout using the Worker guide.
- For a suspected signing incident, suspend signing and distribution of affected artifacts. Independently confirm the last trusted version. A replacement key alone cannot update existing installations pinned to the old public key. Plan a trusted reinstall path and user notice if signing trust cannot be restored.
- Before resuming, validate a clean build, both attestations, signature verification and an upgrade from the last trusted version. Record the resolution, any user action needed and preventive work. Notify affected users through the relevant release channels after review.
