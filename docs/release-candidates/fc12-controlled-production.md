# FC12 controlled production release

| Target | Expected value |
| --- | --- |
| Repository | jeyageethan-dev/SpendReserve |
| Site | https://jeyageethan-dev.github.io/SpendReserve/ |
| Supabase project | nlomzcogrzaejbwnhmjx |
| Previous Pages artifact | 3a1e952a80cca3a197103229636151690f9bdee8 |
| Previous deployed source | 41341f68a7ba1b2c277d2aea3c5eb85b0d400050 |

## Cutover order

1. Keep a verified Git bundle of the live Pages branch, main and release source. Take a fresh PostgreSQL owner dump outside Git. Check its SHA-256 digest and restore it to an isolated database. Check the restored workspace counts, Auth identities, integration schemas and representative financial totals without exporting real records to a hosted preview. Record the production grants and existing validated save RPC alongside the backup.
2. On the isolated restore, apply the reviewed output of `node scripts/build-fc12-production-sql.mjs`. Run the production pilot SQL verifier and authenticated application tests. This script keeps the current validated save RPC and grants for existing nonpilot clients. Apply the production plan as a single transaction. The staging atomic migration contains a blanket write revocation and must not be pushed to production separately.
3. Deploy only the `family-access` Edge Function. Keep `FC12_FAMILY_ACCESS_ENABLED` false or unset and leave the private pilot table empty. Publish the verified source via the existing exact-SHA GitHub Pages workflow. The build flag defaults to false. Verify anonymous requests and nonpilot sessions still use the existing sign-in, workspace save and integration paths.
4. For the controlled pilot, set the GitHub build flag to make the entry point available for server eligibility checks. Add only the two confirmed production Auth UUIDs to the private pilot table and set the matching, server-only `FC12_PRODUCTION_PILOT_IDS` list. Enable the Edge switch after the new Pages artifact is ready. Missing configuration or differing database and Edge lists deny access. Verify one approved session in each role, a nonpilot session, and revocation. Existing Google, Drive and Telegram credentials remain with their current project.
5. Confirm record counts and balances from authorized sessions, without creating or removing real records to exercise the pilot. Use explicitly designated verification records and permissions if a production write test is needed.

## Rollback

Immediately disable the family Edge switch and remove both pilot rows in one database transaction. Enrollment removal waits for in-flight delegated writes holding enrollment locks. Removing enrollment restores the two accounts' previous direct write eligibility. Verify the endpoint denies access and that ordinary workspace saves remain healthy.

If the UI release is implicated, publish a new GitHub Pages commit containing the tree of the verified previous Pages artifact, keeping the rollback in the branch history. Verify the root HTML and production auth routes after CDN propagation. Leave additive Family Connect tables and RPCs inaccessible for investigation. If schema recovery is necessary, prefer targeted forward repair based on the verified backup and current records. A full database rewind would discard later activity and requires a separately approved recovery decision.
