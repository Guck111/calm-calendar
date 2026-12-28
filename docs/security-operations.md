# Release and incident checklist

## Release environments

The release workflow runs `build` in the `release-build` environment, `sign` in `release-signing` and `publish` in `production`. GitHub creates a missing environment on the first run, without rules, and the jobs keep reading the repository secrets. Releases need no approval.

Before a tag that follows a change to `release.yml`, run the workflow by hand on `main`. It builds, signs, inventories and attests without creating a release. A manual run on another branch skips the attestations, which are public. Fix any failing job before tagging.

To keep the secrets away from workflows on other branches, the owner can later move them into the environments and limit each environment to these refs:

| Environment | Allowed refs | Secrets |
| --- | --- | --- |
| `release-build` | Branch `main` and tags `v*` | `CALM_GOOGLE_CLIENT_ID`, `CALM_GOOGLE_CLIENT_SECRET`, `CALM_STATS_KEY` |
| `release-signing` | Branch `main` and tags `v*` | `TAURI_SIGNING_PRIVATE_KEY`, `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` |
| `production` | Tags `v*` only | None |

A repository secret with the same name stays available to every workflow until it is removed. Confirm recovery copies exist before removing it, then check the result with a manual run on `main`.

## Accounts and keys

- Keep account recovery independent of the primary device. Enable MFA on GitHub, Google Cloud, Cloudflare and the Microsoft publishing account. Prefer passkeys or security keys where supported. Register a backup method and store recovery codes offline.
- Keep an encrypted, independently accessible backup of the updater key and its password outside the repository and CI. Never attach key material to a ticket or build log.

## Routine checks

- Review the monthly Dependabot pull requests: one for both npm projects (the app and the Worker), one for Cargo and one for GitHub Actions. Each groups all updates, major versions included. Pull requests do not run `release.yml`, so the GitHub Actions one leaves the release path untried: merge it right after a release, or after merging it run the release workflow by hand on `main` before the next tag. Require normal CI and human review. Keep action revisions pinned. Check the repository's dependency alert settings separately. Version updates and alert delivery have separate controls.
- For a change to window permissions, check the feature in the affected window and run the desktop tests. Keep the shared event and theme grants separate from window movement, resizing and link opening.
- For a change to sign-in, review the exact consent scopes and the account status returned to the webview. Development and E2E use their own Google clients. The acceptance profile can use the release client. Only an official release profile sends usage statistics.
- For a telemetry change, confirm both event catalogs agree and run the Worker tests. Follow the [Worker rollout order](../analytics/README.md#deploying). Keep calendar content out of support material.

## Each release

1. Check the version, commit, test results and [acceptance steps](../README.md#releases).
2. Inspect the signed Windows artifact and `calm-calendar.spdx.json`. Syft makes it, a fixed release checked by its SHA-256 in `release.yml`; update both together. This SPDX inventory covers desktop npm and Cargo build inputs, including development packages. It excludes the separately deployed Worker. It is not a byte-level list of code linked into each binary.
3. Verify the downloaded installers against the expected repository and tag with GitHub CLI. Repeat for each installer. For example, in PowerShell, with the actual installer path in `$file` and the version tag in `$tag`:

   ```powershell
   gh attestation verify $file --repo Guck111/calm-calendar --source-ref "refs/tags/$tag"
   gh attestation verify $file --repo Guck111/calm-calendar --source-ref "refs/tags/$tag" --predicate-type https://spdx.dev/Document/v2.3
   ```

   The release also carries `calm-calendar.intoto.jsonl`, the signed provenance of its installers, `latest.json` and the inventory, written by the `attest` job. With it the first command needs no record from GitHub: add `--bundle calm-calendar.intoto.jsonl`. The inventory attestation of the second command is not in the file.

4. Review the draft, test both upgrade paths and confirm settings and sign-in survive. Publish by hand. Microsoft Store submission remains separate.

## If something goes wrong

- The maintainer receiving a [private report](../SECURITY.md) records the affected versions, channel, time, impact and owner privately. Reports come by email or through GitHub's private report form (watch the repository's security alerts). Answer within the time [SECURITY.md](../SECURITY.md) promises. Keep personal data and credentials out of the report.
- Pause publication and affected automation. Preserve relevant run IDs, commit IDs, artifact digests and access records. Identify affected releases and accounts. Coordinate changes with the account owner.
- For account access problems, use the provider's recovery process, revoke affected access and review maintainers, apps, environment secrets and recent deployments. For statistics configuration, coordinate the Worker and desktop rollout using the Worker guide.
- For a suspected signing incident, suspend signing and distribution of affected artifacts. Independently confirm the last trusted version. A replacement key alone cannot update existing installations pinned to the old public key. Plan a trusted reinstall path and user notice if signing trust cannot be restored.
- Before resuming, validate a clean build, both attestations, signature verification and an upgrade from the last trusted version. Record the resolution, any user action needed and preventive work. Notify affected users through the relevant release channels after review.
