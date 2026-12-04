// Checks that danielyakobian.com and cloudmediashrinker.com are up, and keeps one GitHub issue open while they aren't.
// .github/workflows/uptime.yml runs it every 15 minutes. This repository is public so those runs cost nothing; the site's
// source is in a separate, private repository, so nothing here reads the site's files. Every check looks at the live sites.
//
// Locally, `node uptime.cjs` prints the results and exits nonzero for a real failure. In GitHub Actions (GITHUB_TOKEN and
// GITHUB_REPOSITORY set) it also opens an issue that mentions the owner when a check fails, keeps that
// issue's status current while checks keep failing, and comments and closes it once every check passes. A check that starts
// failing while the issue is already open gets its own comment that mentions the owner, so one long-running failure can't hide
// a new one. The issue body keeps a hidden list of the checks already alerted on.
// UPTIME_TEST_ALERT=true adds a pretend failure, to test the issue and its email, without failing a healthy run.
// With SLACK_WEBHOOK_URL set (the #alerts-danielyakobian-com incoming webhook, a repository secret), it also posts to Slack when it
// opens the issue, when a new check starts failing, and when it closes the issue, not on the updates in between. A failed Slack
// post never stops the issue work, and a failed GitHub call during a real outage still posts to Slack.
//
// The analytics checks confirm that each home page and the analytics.js it loads agree: the script is the version the page asks
// for, tags events with that version, and sends to the expected PostHog project. Because they compare live pages with the live
// script, they no longer notice production stuck on an older deploy (a rollback, or a deploy that never starts): an old page and
// its old script still agree. Failed deploys are reported by the site repo's deploy alert.
const tls = require('node:tls');
const fs = require('node:fs');

const SITE = (process.env.UPTIME_SITE || 'https://danielyakobian.com').replace(/\/$/, '');
const WWW = (process.env.UPTIME_WWW || 'https://www.danielyakobian.com').replace(/\/$/, '');
// The app's pages, published from cloud-media-shrinker/ at the root of the app's own domain.
const CMS = (process.env.UPTIME_CMS || 'https://cloudmediashrinker.com').replace(/\/$/, '');
// PostHog's public project key, the same one the site's analytics.js uses.
const TOKEN = 'phc_phFn2Yijfyw4fMQxXDN878EUWihevmGmEWrUK27bUX4J';
const TITLE = 'Site check failed';
const OWNER = 'danielyaa5';
const ATTEMPTS = Number(process.env.UPTIME_ATTEMPTS || 3);
const RETRY_WAIT_MS = Number(process.env.UPTIME_RETRY_WAIT_MS || 20000);
// Waits between tries of a GitHub or Slack call that failed.
const API_RETRY_WAIT_MS = Number(process.env.UPTIME_API_RETRY_WAIT_MS || 5000);
const TIMEOUT_MS = 20000;
const CERT_MIN_DAYS = 14;
// GitHub refuses issue titles longer than 256 characters.
const TITLE_MAX = 256;
// Hosts whose certificates are checked: every https origin above, unless the tests name a fixture host.
const TLS_HOSTS = (process.env.UPTIME_TLS_HOSTS ?? [SITE, WWW, CMS].filter(origin => origin.startsWith('https:'))
  .map(origin => new URL(origin).hostname).join(',')).split(',').filter(Boolean);

// Each home page loads /analytics.js?v=N from its own origin. Fetch the page, then the script at that exact URL, and check that
// they agree. Both are fetched again on every attempt, so a retry never judges an earlier answer. The script is read as text
// with strict patterns and never run.
function analyticsVersionCheck(name, origin) {
  return { name, url: `${origin}/analytics.js`, run: async () => {
    const started = Date.now();
    const failure = detail => ({ ok: false, ms: Date.now() - started, detail });
    const page = await request(`${origin}/`);
    if (page.status !== 200) return failure(`home page answered ${page.status}, expected 200`);
    const wanted = page.body.match(/<script src="\/analytics\.js\?v=([0-9]+)"/)?.[1];
    if (!wanted) return failure('home page has no analytics.js?v= script tag');
    const script = await request(`${origin}/analytics.js?v=${wanted}`);
    if (script.status !== 200) return failure(`analytics.js?v=${wanted} answered ${script.status}, expected 200`);
    if (!script.body.includes('posthog')) return failure('analytics.js doesn\'t contain "posthog"');
    const version = script.body.match(/^\s*const ANALYTICS_VERSION = ['"]([0-9]+)['"];\s*$/m)?.[1];
    const token = script.body.match(/^\s*const TOKEN = ['"](phc_[A-Za-z0-9]+)['"];\s*$/m)?.[1];
    if (!version || !token) return failure('can\'t read ANALYTICS_VERSION or TOKEN from analytics.js');
    if (version !== wanted) return failure(`script is v${version}, page asks for v${wanted}`);
    if (!/\banalytics_version:\s*ANALYTICS_VERSION\b/.test(script.body)) return failure('analytics.js has no analytics_version marker');
    if (token !== TOKEN) return failure('analytics.js uses a different PostHog token');
    const ms = Date.now() - started;
    return { ok: true, ms, detail: `page and script agree on v${version} in ${ms} ms` };
  } };
}

const CHECKS = [
  { name: 'Home page', url: `${SITE}/`, status: [200], includes: 'Daniel Yakobian' },
  // Each page's own title, so a rewrite that serves the home page in its place fails.
  { name: 'Resume', url: `${SITE}/resume/`, status: [200], includes: 'Resume | Daniel Yakobian' },
  { name: 'Motorcycle rentals', url: `${SITE}/motorcycle-rentals/`, status: [200], includes: 'Motorcycle Rentals | Daniel Yakobian' },
  { name: 'Blog', url: `${SITE}/blog/`, status: [200], includes: 'Blog | Daniel Yakobian' },
  { name: 'Cloud Media Shrinker', url: `${CMS}/`, status: [200], includes: 'Cloud Media Shrinker: Decimate your iCloud storage' },
  { name: 'Cloud Media Shrinker help', url: `${CMS}/help/`, status: [200], includes: 'How to use Cloud Media Shrinker' },
  { name: 'Cloud Media Shrinker what\'s new', url: `${CMS}/whats-new/`, status: [200], includes: 'What&#x27;s new in Cloud Media Shrinker' },
  // Old links to the app's pages on danielyakobian.com, from posts, the App Store and older app versions.
  { name: 'Cloud Media Shrinker old address', url: `${SITE}/cloud-media-shrinker/help/`, status: [301, 308], location: `${CMS}/help/` },
  analyticsVersionCheck('Analytics version', SITE),
  analyticsVersionCheck('Cloud Media Shrinker analytics version', CMS),
  // The site's vercel.json rewrites /dy-relay/ to PostHog so ad blockers don't drop the site's analytics.
  { name: 'Analytics relay', url: `${SITE}/dy-relay/static/array.js`, status: [200], includes: 'posthog' },
  // Vercel canonicalizes this route with a slash; its specific rewrite must strip that slash for PostHog.
  { name: 'Analytics relay config', url: `${SITE}/dy-relay/array/${TOKEN}/config/`, status: [200], validate: body => {
    try {
      const config = JSON.parse(body);
      return config && typeof config === 'object' && !Array.isArray(config) ? null : 'remote config is not a JSON object';
    } catch {
      return 'remote config is not valid JSON';
    }
  } },
  // The sign-up function only takes POST, so a GET answering 405 from the function shows it is deployed and running.
  // It answers in JSON only when asked to, as the page's script does; otherwise it redirects like a no-JavaScript form post.
  { name: 'Email sign-up function', url: `${SITE}/api/subscribe/`, accept: 'application/json', status: [405], includes: 'method_not_allowed' },
  { name: 'www redirect', url: `${WWW}/`, status: [301, 302, 307, 308], location: `${SITE}/` },
];

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

// One request as every check makes it: no redirects followed, no cached copy, and a time limit.
async function request(url, accept) {
  const response = await fetch(url, {
    redirect: 'manual',
    headers: { 'User-Agent': 'danielyakobian.com-uptime-check', 'Cache-Control': 'no-cache', ...(accept ? { Accept: accept } : {}) },
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  return { status: response.status, location: response.headers.get('location'), body: await response.text() };
}

async function fetchCheck(check) {
  const started = Date.now();
  const response = await request(check.url, check.accept);
  const body = response.body;
  const ms = Date.now() - started;
  if (!check.status.includes(response.status)) return { ok: false, ms, detail: `answered ${response.status}, expected ${check.status.join(' or ')}` };
  if (check.includes && !body.includes(check.includes)) return { ok: false, ms, detail: `page doesn't contain "${check.includes}"` };
  if (check.validate) {
    const detail = check.validate(body);
    if (detail) return { ok: false, ms, detail };
  }
  if (check.location && response.location !== check.location) return { ok: false, ms, detail: `redirects to ${response.location || 'nowhere'}, expected ${check.location}` };
  return { ok: true, ms, detail: `${response.status} in ${ms} ms` };
}

// An untrusted, expired or wrong-host certificate fails the handshake itself, so it arrives as an error with its reason.
function certificateCheck(host) {
  return new Promise(resolve => {
    const started = Date.now();
    let settled = false;
    const finish = result => { if (!settled) { settled = true; resolve({ ms: Date.now() - started, ...result }); } };
    const socket = tls.connect({ host, port: 443, servername: host, timeout: TIMEOUT_MS }, () => {
      const cert = socket.getPeerCertificate();
      socket.end();
      const days = Math.floor((new Date(cert?.valid_to) - Date.now()) / 86400000);
      if (!Number.isFinite(days)) finish({ ok: false, detail: 'certificate has no readable expiry date' });
      else if (days < CERT_MIN_DAYS) finish({ ok: false, detail: `certificate expires in ${days} days (${cert.valid_to})` });
      else finish({ ok: true, detail: `valid for ${days} more days` });
    });
    socket.on('timeout', () => { socket.destroy(); finish({ ok: false, ms: TIMEOUT_MS, detail: 'TLS connection timed out' }); });
    socket.on('error', error => finish({ ok: false, detail: `TLS connection failed (${error.code || error.message})` }));
    socket.on('close', () => finish({ ok: false, detail: 'TLS connection closed before the handshake finished' }));
  });
}

async function run(check) {
  let result;
  for (let attempt = 1; attempt <= ATTEMPTS; attempt++) {
    try {
      result = check.run ? await check.run() : await fetchCheck(check);
    } catch (error) {
      result = { ok: false, ms: null, detail: error.name === 'TimeoutError' ? `no answer within ${TIMEOUT_MS / 1000} s` : `request failed (${error.cause?.code || error.message})` };
    }
    if (result.ok) break;
    if (attempt < ATTEMPTS) await sleep(RETRY_WAIT_MS);
  }
  return { name: check.name, url: check.url, ...result };
}

// GET and PATCH are tried up to 3 times on a network error, timeout or 5xx answer. POST is tried once, so a slow answer can't
// turn into a second issue or comment.
async function github(method, path, body) {
  const api = process.env.GITHUB_API_URL || 'https://api.github.com';
  const tries = method === 'POST' ? 1 : 3;
  for (let attempt = 1; ; attempt++) {
    let response;
    try {
      response = await fetch(`${api}/repos/${process.env.GITHUB_REPOSITORY}${path}`, {
        method,
        headers: {
          Authorization: `Bearer ${process.env.GITHUB_TOKEN}`,
          Accept: 'application/vnd.github+json',
          'X-GitHub-Api-Version': '2022-11-28',
          'Content-Type': 'application/json',
        },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
    } catch (error) {
      if (attempt >= tries) throw error;
      await sleep(API_RETRY_WAIT_MS);
      continue;
    }
    if (response.status >= 500 && attempt < tries) {
      await sleep(API_RETRY_WAIT_MS);
      continue;
    }
    if (!response.ok) throw new Error(`GitHub ${method} ${path} answered ${response.status}: ${(await response.text()).slice(0, 300)}`);
    return response.status === 204 ? null : response.json();
  }
}

// Tried twice. A retry after a slow answer can post twice, which is better than not at all.
async function slack(text) {
  if (!process.env.SLACK_WEBHOOK_URL) return;
  for (let attempt = 1; attempt <= 2; attempt++) {
    try {
      const response = await fetch(process.env.SLACK_WEBHOOK_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text, unfurl_links: false }),
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      if (response.ok) return void console.log('Posted to Slack');
      console.log(`::warning title=Slack post failed::HTTP ${response.status}`);
    } catch (error) {
      console.log(`::warning title=Slack post failed::${error.message}`);
    }
    if (attempt < 2) await sleep(API_RETRY_WAIT_MS);
  }
}

// The hosts these results are about, for alert text.
function hostsOf(results) {
  const hosts = [...new Set(results.map(r => new URL(r.url).hostname))];
  return hosts.length > 1 ? `${hosts.slice(0, -1).join(', ')} and ${hosts.at(-1)}` : hosts[0];
}

// The issue title names the first few failing checks and counts the rest, within GitHub's limit.
function titleFor(failures) {
  const names = failures.map(r => r.name);
  const title = `${TITLE}: ${names.slice(0, 3).join(', ')}${names.length > 3 ? ` and ${names.length - 3} more` : ''}`;
  return title.length > TITLE_MAX ? `${title.slice(0, TITLE_MAX - 1)}…` : title;
}

// The checks already alerted on are kept in a hidden comment at the end of the issue body.
const ALERTED = /<!-- alerted: (.*?) -->/;
const alertedIn = issue => issue.body?.match(ALERTED)?.[1].split('|').filter(Boolean) ?? [];
const withAlerted = (body, names) => `${body}\n<!-- alerted: ${names.join('|')} -->\n`;

function report(results, now, runUrl) {
  const failed = results.filter(r => !r.ok);
  const lines = [
    failed.length
      ? `@${OWNER} ${failed.length === 1 ? 'a check is' : `${failed.length} checks are`} failing on ${hostsOf(failed)} as of ${now}.`
      : `Every check passes as of ${now}.`,
    '',
    '| Check | Result |',
    '| --- | --- |',
    ...results.map(r => `| ${r.ok ? '✅' : '❌'} [${r.name}](${r.url}) | ${r.detail} |`),
    '',
  ];
  if (runUrl) lines.push(`Latest run: ${runUrl}`, '');
  if (failed.length) lines.push('This issue is updated every 15 minutes while checks fail, and closes itself when they all pass again.');
  return lines.join('\n');
}

(async () => {
  const checks = [...CHECKS, ...TLS_HOSTS.map(host => ({ name: `${host} TLS certificate`, url: `https://${host}/`, run: () => certificateCheck(host) }))];
  const results = await Promise.all(checks.map(run));
  const realFailed = results.filter(r => !r.ok);
  const realFailure = realFailed.length > 0;
  const testAlert = process.env.UPTIME_TEST_ALERT === 'true';
  const syntheticOnly = testAlert && !realFailure;
  if (testAlert) results.push({ name: 'Alert test (not a real outage)', url: `${SITE}/`, ok: false, ms: null, detail: 'pretend failure, started by hand' });

  const failed = results.filter(r => !r.ok);
  for (const r of results) console.log(`${r.ok ? 'ok  ' : 'FAIL'} ${r.name}: ${r.detail} (${r.url})`);
  for (const r of failed) console.log(`::warning title=${r.name} failed::${r.detail} (${r.url})`);

  const now = new Date().toISOString().replace(/\.\d+Z$/, ' UTC').replace('T', ' ');
  const runUrl = process.env.GITHUB_RUN_ID ? `${process.env.GITHUB_SERVER_URL}/${process.env.GITHUB_REPOSITORY}/actions/runs/${process.env.GITHUB_RUN_ID}` : '';
  const runLink = runUrl ? ` · <${runUrl}|run>` : '';
  const body = report(results, now, runUrl);
  if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${body}\n`);
  // Setting the eventual exit status lets all issue and notification work finish, including local runs.
  if (realFailure) process.exitCode = 1;
  if (!process.env.GITHUB_TOKEN || !process.env.GITHUB_REPOSITORY) return;

  const describe = list => list.map(r => `${r.name} (${r.detail})`).join(', ');
  const realNames = realFailed.map(r => r.name);
  let alertedSlack = false;
  try {
    const issues = await github('GET', `/issues?state=open&per_page=100&creator=${encodeURIComponent('github-actions[bot]')}`);
    const open = issues.find(issue => !issue.pull_request && issue.title.startsWith(TITLE));
    if (failed.length && !open) {
      const title = syntheticOnly ? `${TITLE} (test, not a real outage)` : titleFor(realFailed);
      const issue = await github('POST', '/issues', { title, body: withAlerted(body, realNames) });
      console.log(`Opened issue #${issue.number}: ${issue.html_url}`);
      alertedSlack = true;
      await slack(syntheticOnly
        ? `:test_tube: Uptime alert test, not a real outage. <${issue.html_url}|Issue #${issue.number}> closes on the next run.`
        : `:red_circle: Failing on ${hostsOf(realFailed)}: ${describe(realFailed)}. <${issue.html_url}|Issue #${issue.number}>${runLink}`);
    } else if (failed.length) {
      // A test issue lists no checks, so a real failure while it is open counts as new and alerts.
      const wasTest = open.title === `${TITLE} (test, not a real outage)`;
      const alerted = alertedIn(open);
      const newFailures = realFailed.filter(r => !alerted.includes(r.name));
      const title = realFailure ? titleFor(realFailed) : open.title;
      await github('PATCH', `/issues/${open.number}`, {
        body: withAlerted(body, [...new Set([...alerted, ...realNames])]),
        ...(title !== open.title ? { title } : {}),
      });
      console.log(`Updated issue #${open.number}`);
      if (newFailures.length) {
        const lead = wasTest ? 'This is now a real outage' : 'Now also failing';
        await github('POST', `/issues/${open.number}/comments`, { body: `@${OWNER} ${lead}: ${describe(newFailures)}.` });
        alertedSlack = true;
        await slack(`:red_circle: ${lead} on ${hostsOf(newFailures)}: ${describe(newFailures)}. <${open.html_url}|Issue #${open.number}>${runLink}`);
      }
    } else if (open) {
      await github('POST', `/issues/${open.number}/comments`, { body: `Back up: ${body}` });
      await github('PATCH', `/issues/${open.number}`, { state: 'closed', state_reason: 'completed' });
      console.log(`Closed issue #${open.number}`);
      await slack(`:large_green_circle: ${hostsOf([{ url: SITE }, { url: CMS }])} are back up: all ${results.length} checks pass. Closed <${open.html_url}|issue #${open.number}>.`);
    }
  } catch (error) {
    // GitHub failing must not silence a real outage. This posts on every run until GitHub answers again.
    if (realFailure && !alertedSlack) {
      await slack(`:red_circle: Failing on ${hostsOf(realFailed)}: ${describe(realFailed)}. The alert issue couldn't be updated${runLink}`);
    }
    throw error;
  }
})().catch(error => {
  console.error(error);
  process.exit(1);
});
