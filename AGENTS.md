# Christmas Quiz

For an explicitly requested production release, use the official [deploy-christmasquiz skill](.agents/skills/deploy-christmasquiz/SKILL.md). Production deploys from GitHub `main` to `ubuntu-web` over Tailscale. The AWS deployment files are legacy backups.

## OpenAI API calls during updates

During development, testing, troubleshooting, deployment, or release verification, call the OpenAI API only when the user explicitly requests a real API call for that task. For routine grading checks, mock OpenAI responses or disable OpenAI in the isolated test process. Verify the live site through read-only health checks. Player-initiated grading follows the production configuration.
