# site-uptime

Checks every 15 minutes that [danielyakobian.com](https://danielyakobian.com) and [cloudmediashrinker.com](https://cloudmediashrinker.com) are up, and raises an alert when they aren't. Everything is in [`uptime.cjs`](uptime.cjs), run by [`.github/workflows/uptime.yml`](.github/workflows/uptime.yml).

## What it checks

- The home page, resume, motorcycle rentals and blog pages on danielyakobian.com answer 200 with the expected text. Each subpage must show its own title, so a route that serves the home page instead fails.
- The Cloud Media Shrinker home, help and what's new pages on cloudmediashrinker.com answer 200 with the expected text.
- The app's old help address on danielyakobian.com redirects to cloudmediashrinker.com.
- `www.danielyakobian.com` redirects to `danielyakobian.com`.
- Analytics on both sites: each home page and the `analytics.js?v=N` it loads agree. The script is version N, tags events with that version, and uses the expected PostHog project.
- The analytics relay on danielyakobian.com serves PostHog's script and its remote config.
- The email sign-up function is deployed and running.
- The TLS certificates of danielyakobian.com, www.danielyakobian.com and cloudmediashrinker.com are trusted and valid for at least 14 more days.

A failing check is tried up to 3 times, 20 seconds apart, before it counts.

## Alerts

When a check fails, the run opens one issue titled "Site check failed: ..." that mentions `@danielyaa5`, so GitHub sends an email. While checks keep failing, each run updates that issue instead of opening another. If a different check starts failing while the issue is open, the run comments on the issue and mentions `@danielyaa5` again, so one long-running failure can't hide a new one. When every check passes again, the run comments on the issue and closes it.

It also posts to Slack when it opens the issue, when a new check starts failing, and when it closes the issue, not on the updates in between. The webhook URL is the `SLACK_ALERTS_WEBHOOK` repository secret. A failed Slack post never stops the issue work, and if GitHub can't be reached during a real outage, the run still posts to Slack.

GitHub and Slack calls give up after 20 seconds. Reading or updating the issue is tried up to 3 times and a Slack post twice. Opening an issue or commenting is tried once, so a slow answer can't create a duplicate.

## Why it has its own public repo

The site's source repo is private. GitHub Actions minutes are free in public repos, while a run every 15 minutes would cost a private repo about 2,900 minutes a month. This repo holds only the monitor: no site code and nothing secret.

## Run it locally

With Node.js 22 or later:

```sh
node uptime.cjs
```

It prints one line per check and exits 1 if any check fails. Without `GITHUB_TOKEN` and `GITHUB_REPOSITORY` set, it doesn't touch issues or Slack.

To run the tests:

```sh
node test/uptime.test.cjs
```

The tests run the real monitor against a local server on 127.0.0.1 with fake GitHub and Slack endpoints, and block every other request, so they never contact the live sites. There are no dependencies to install. GitHub runs them on every push and pull request.

## Send a test alert

Actions → Uptime check → Run workflow → tick "Add a pretend failure to test the alert issue and email" → Run workflow.

The run adds a pretend failure, opens an issue titled "Site check failed (test, not a real outage)" and posts to Slack. If the sites are healthy, the run still passes and the next scheduled run closes the issue. If a real check fails while the test issue is open, the issue is relabeled and you get a real alert.

## What the analytics check can't see

The analytics check compares the live pages with the live script, so it catches a page and script that disagree. It no longer notices production stuck on an older deploy, such as after a rollback or when a deploy never starts: the old pages and the old script still agree. Failed deploys are reported by the site repo's deploy alert.

## If the checks stop running

GitHub turns off scheduled workflows in public repos after 60 days without activity in the repo. To turn the check back on, open the Actions tab, pick Uptime check, and click Enable workflow. A daily watchdog in the site repo posts to Slack if runs stop, or keep failing without an open alert issue.
