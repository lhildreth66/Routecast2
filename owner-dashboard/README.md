# RouteCast Owner Dashboard — Friday setup

Approved design: blue-and-white desktop owner console, left navigation, subscriber KPI cards, subscriber-source donut, most-used features, recent suggestions, and trends. Match the approved November 25 mockup; scenic branding, interactive filters and charts can be added in later iterations. Never populate production panels with sample statistics.

## Friday, November 27, 2026: first private session

1. Open your trusted RouteCast GitHub Codespace. Ensure no uncommitted work would be overwritten before switching branches.
2. In the terminal run:
   ```bash
   git fetch origin
   git switch routecast-owner-dashboard-v1
   python3 -m py_compile owner-dashboard/dashboard.py
   python3 owner-dashboard/dashboard.py
   ```
   If the branch is not yet local, use `git switch --track origin/routecast-owner-dashboard-v1`.
3. If prompted, enter the production ADMIN_API_KEY from the Render routecast-backend environment. The terminal prompt hides it. Never paste it into chat, source code, a GitHub issue, a URL, or browser JavaScript.
4. In Codespaces Ports, forward port 8765 and verify visibility is Private. Open the forwarded HTTPS address. Use the temporary dashboard login shown in the terminal (username owner).
5. Refresh and confirm Apple and Google counts, trial accounts, and complimentary grants. Compare against App Store Connect and Google Play Console. The existing backend counts active status, not independently verified paid entitlements; canceled-but-unexpired subscriptions may be omitted.
6. Stop with Ctrl+C. This preview is not permanent hosting; the temporary dashboard password changes each launch.

## Next implementation phases

- Reconcile subscription statuses with platform records and distinguish paid/trial/granted/test accounts; add daily snapshots and historical reporting.
- Audit current mobile analytics implementation. Older frontend documentation describes local-only analytics, but the referenced analytics.ts file was absent at the inspected path. Do not assume centralized tracking exists. Add first-party, authenticated, batched and idempotent event ingestion using the existing backend and database. Collect only allowlisted event names, coarse platform/version, timestamp and pseudonymous account ID; no precise coordinates or unnecessary identifiers. Measure distinct users and actual feature use separately from attempted access. Review privacy disclosures and retention.
- Add Suggestions to the mobile app for current and future users, with categories, optional contact permission, input validation, rate limits, and acknowledgment. Owner inbox should support status, filtering, export, and private notes. No public posting by default.
- Deploy a separate production owner console only after validating auth, permissions, TLS, tests, secret storage, and hosting configuration. The proposed address is admin.routecastweather.com, not yet configured. No administrator secrets in client-side code. No Google Analytics or paid external analytics services.
- Keep existing mobile functionality unchanged until tested. Do not merge or deploy this branch automatically.

Current branch contains a read-only subscriber preview and design placeholders. It does not yet collect usage events, customer suggestions or live trends. Production authentication and runtime tests remain to be completed.


## Hildreth Technologies portfolio (owner-confirmed product types)

One private, responsive owner console with separate tabs and an all-products overview.

| Product | Type | Data source to connect |
| --- | --- | --- |
| RouteCast | Mobile app | Existing backend stats, Apple App Store Connect, Google Play Developer API and first-party feature events |
| Emergent VPN | Mobile app | Its own billing/backend and applicable Apple/Google subscription data |
| Endoscopy Nurse Pro | Mobile app | Its own backend and applicable Apple/Google data |
| Simple Background Remover | Mobile app in testing | Test metrics separately; include production metrics only when published |
| MedPolicyRef | Website / SaaS | Its own account database, website billing and first-party web usage events |
| Patriot News US | Website | Its own account database, website billing and first-party web usage events |
| TikHooks2 | Website | Its own account database, website billing and first-party web usage events |

Confirm actual app-store publication and backend/billing providers before connecting. Do not assume each product uses the same database or payment provider. Mobile dashboards distinguish Apple and Google; website dashboards use web registrations, active accounts, visitors, conversions, paid subscriptions and revenue. Visitor counts need privacy-conscious first-party instrumentation if not currently recorded. Keep source definitions and dates explicit; missing metrics show unavailable, not zero. Portfolio totals count subscriptions, not unique people across products, unless deduplication is justified and implemented.

Use server-side read-only integration adapters and separate scoped credentials where feasible, never public source or browser-side secrets. Suggestions and feature usage should be tagged by product. For VPN analytics collect only coarse app feature usage, never browsing history, traffic destinations, or connection content.

The prototype now includes navigation and type-specific dashboard layouts. Only RouteCast has a prepared live-data adapter; no other product integrations or verified live counts yet. No production changes or permanent hosting. Add installable PWA manifest/icons and secure HTTPS hosting after authentication and testing are complete.


## Corporate website and first-party web analytics

HildrethTechnology.com is a separate website dashboard, making eight products/website tabs in addition to the portfolio overview. The corporate site's private repository was inspected: frontend pages include Home, About, OurWork, Contact, Privacy, Terms and NotFound; the existing FastAPI backend stores contact submissions. No visitor analytics endpoint was identified in the inspected backend. Connect aggregate contact metrics through an authenticated read-only adapter; never copy contact message bodies into analytics. Do not treat the corporate website as a subscription app or invent a signup funnel for it.

For HildrethTechnology.com and all applicable website businesses, implement first-party analytics with:
- Monthly unique visitor estimates (pseudonymous browser identifiers where consent permits), sessions, page views, new/returning visitors, active engagement time, bounce rate (define explicitly as non-engaged sessions), landing and exit pages, date comparisons.
- Referring domain, sanitized campaign tags (UTM source/medium/campaign), broad channel, direct/unknown, approximate country/region, device and browser categories. Do not store full referrer URLs, query strings, precise location, or raw IPs for analytics.
- Page performance and conversion funnels: page view, product-link click, contact start/success/failure for corporate site; signup start, step completion, validation error, verification, checkout and confirmed purchase where those steps actually exist on other sites. Measure time between steps and distinguish attempted from completed events.
- Allowlisted client/server error codes, HTTP failures and timing buckets; no passwords, form contents, payment data, session replay, keystrokes, or personal search strings. Correlate aggregate abandonment and errors without claiming causal proof. Offer optional explicit feedback for reported reasons.
- Filter known bots and owner/test traffic, make collection consent-aware, define retention and deletion, and document measurement limitations (blocked tracking, missing referrers, multiple devices, small geographic cohorts). No Google Analytics or external analytics platform.
- Show monthly traffic, acquisition channels, geographic breakdown, engagement, most visited pages, conversion and error panels; corporate product outbound clicks and contact completion, not Apple/Google subscribers. Attribute downstream conversions only where a privacy-conscious supported attribution mechanism is implemented.
- Use shared event schema with product ID, timestamp, event type, normalized page/feature ID, coarse context and opaque event ID; separate authenticated collection/aggregation boundaries per product. Protect against spam, duplicate events, and unauthorized dashboard access. Keep metrics unavailable until actual events or verified records exist.

This update adds corporate and web-specific dashboard layouts only. No visitor tracking, contact-count adapter, historical import, production deployment, or website code changes have been made yet. Test syntax, auth, event schema and UI before release.


## Updated web analytics strategy — existing Google Analytics properties (owner confirmation, Nov 25)

This supersedes the earlier blanket plan to avoid Google Analytics as a data source: the owner wants a first-party dashboard UI, not to use Google's reporting interface. The owner reports existing Google Analytics accounts/properties for HildrethTechnology.com and Patriot News US, and possibly TikHooks2. Property IDs, permissions, active tagging, historical coverage and exact property-to-domain mapping remain unverified. Keep first-party event collection available for missing metrics and products without GA4.

- Use the official GA4 Data API (read-only), not scraping or embedding Google's UI. On Friday, verify GA4 numeric property IDs (not G- measurement IDs) and property-to-host mappings, enable Data API in Google Cloud, grant a dedicated service account Viewer access to each authorized property, and store credentials in server-side secrets only (never GitHub, browser, or chat). Use the analytics.readonly scope; consider keyless credentials where supported. Verify access and test a report before production deployment.
- Pull aggregate report data via runReport/batchRunReports. Support date ranges today, 7/30/90 days, calendar month, prior period and custom range. Show totalUsers/activeUsers with explicit definitions, newUsers, sessions, screenPageViews, bounceRate, engagementRate, averageSessionDuration and engaged time where compatible; use sessionSourceMedium/sessionDefaultChannelGroup, country/region, deviceCategory, landingPage and normalized page paths. Do not sum daily unique users for monthly unique users. Query date-range totals directly; handle thresholding, missing data, quota and processing delay. Avoid full URLs/query strings or small identifying cohorts.
- Show historical data where collected and available, data source label and last successful sync; use cached aggregates with clear freshness and no fabricated zeroes. GA4 data is not necessarily real-time, complete or a source of truth for paid subscriptions. Use product billing records for actual subscriptions, conversions and revenue, reconciling definitions before aggregating.
- Website funnels and error diagnosis require relevant events already instrumented or added later. Corporate site funnel: product clicks and contact submissions. Other websites: registration, validation, email verification, checkout, payment and confirmation as applicable. Combine GA4 aggregates with privacy-conscious first-party error counts; no passwords, form content, payment data, raw IPs or session replay. Correlation is not proof of cause.
- Do not add a new GA4 tag or change existing properties without reviewing current tracking/consent and owner approval. Avoid duplicate events and double-counting between sources. Existing GA4 is optional for each product; mobile app analytics still use first-party events and store/billing APIs where appropriate.
- Official docs: https://developers.google.com/analytics/devguides/reporting/data/v1/quickstart and https://developers.google.com/analytics/devguides/reporting/data/v1/api-schema .

Status: requirements recorded only; GA4 connector, credentials, property verification, actual reports, tests and live deployment are not yet complete.

## November 26: launch preparation

The website tabs now include a server-side GA4 report adapter and PWA assets. Install dependencies with `python -m pip install -r owner-dashboard/requirements.txt`, then run `python -m unittest discover -s owner-dashboard -p 'test_*.py' -v`. The GA4 properties use the numeric IDs in GA4_HILDRETH_PROPERTY_ID, GA4_PATRIOT_PROPERTY_ID, GA4_TIKHOOKS_PROPERTY_ID and GA4_MEDPOLICYREF_PROPERTY_ID. Set Google application credentials using a server-side secret file and GOOGLE_APPLICATION_CREDENTIALS; give its service account Viewer permission for each selected GA4 property and enable the GA4 Data API. Never commit keys or passwords. Verify property-to-domain mapping before connecting.

For an isolated Render web service, use branch routecast-owner-dashboard-v1, root directory owner-dashboard, build command `pip install -r requirements.txt`, start command `python dashboard.py`, and environment DASHBOARD_HOSTED=1, a randomly generated DASHBOARD_PASSWORD of at least 24 characters, and optional ADMIN_API_KEY (RouteCast backend only). Use HTTPS and validate login, access controls and actual counts before opening the dashboard to routine use. Confirm hosting plan/cost before creating the service. Do not change the existing RouteCast service. The public assets are only icons, manifest and a non-caching worker; business pages require authentication. Browser installation is subject to Chrome/Edge support and verified HTTPS. No public deployment or production data connection has been performed.


## Endoscopy Nurse Pro backend reporting (read-only)

The existing private owner dashboard at /apps/endoscopy-nurse-pro retrieves aggregate counts and an authenticated, read-only customer directory directly from MongoDB. No extra service, no changes to the Endoscopy backend or mobile app. No database writes or migrations. The other product pages do not use this connection.

Configure only the existing hildreth-dashboard Render service with ENDOSCOPY_MONGO_URL (the URI of a separate MongoDB user with solely the built-in read role on the application database) and ENDOSCOPY_DB_NAME (the verified database name). Do not reuse the application's write-enabled URI. Never paste credentials in chat, commit them or expose them to the browser. Restrict network access to the dashboard's necessary egress addresses. TLS is required. The adapter verifies the authenticated user's exact read role before each snapshot. If either variable is missing, no connection is attempted. Invalid, unauthorized or failed requests show unavailable without invented counts.

The 17 validated metrics, module counts and labels remain the same. Active subscription records are not independently verified paid subscriptions. Weekly windows are four consecutive seven-day periods, oldest first. Query load is bounded: a 12-second client deadline, sequential counts, small pool, five-minute success cache, one-minute failure cooldown. Real query load and Atlas compatibility need live verification with the dedicated read-only credential.

Deployment: after isolated tests and approval, release only to routecast-owner-dashboard-v1. Do not change gi-nurse-trainer main, the live Endoscopy service or its environment, billing, public websites or any other dashboard settings. Set the two new variables only on hildreth-dashboard, then verify actual counts and timestamp with the owner. To disable the integration, remove those variables from the dashboard; configuration changes may restart the dashboard. The Endoscopy application is not redeployed.

The Endoscopy Nurse Pro **View Customers** page uses the same dedicated read-only connection and verifies its database role before each request. It displays 25 accounts per page, sortable by name, email, registration date, stored subscription status, plan, provider and expiration, with an exact rolling 72-hour registration count on page 1. No email-verification state is inferred; the backend does not define that field. An explicit projection excludes credentials, tokens, purchase receipts and learning activity. Customer responses require owner authentication, are not cached, and use bounded MongoDB queries. No new environment variables or application deployment are needed if the existing reporting connection is configured. Confirm live read access without printing customer details to logs or chat.

## Automatic Google Ads reporting

Set GOOGLE_ADS_CUSTOMER_ID=4858810197 only on hildreth-dashboard. Reuses its existing Google service account and application default credentials. Google Cloud project hildreth-dashboard must have Explorer access; Google Ads account must grant the service account Read only. Developer tokens were sunset in September 2026. The API uses only GoogleAdsService SearchStream queries, with a five-minute shared cache, one-minute failure cooldown, and fixed v26 HTTPS endpoint. No campaign mutations. App and conversion-action IDs verified against Google Ads account; Android app campaigns only. Other campaigns are intentionally excluded. Install and in-app purchase conversions are segmented separately from cost to avoid duplicated spend. Today is partial; Google may revise attributed conversion data. A missing or disabled conversion action yields unknown, not zero. Attribution value is not actual verified store revenue. The historical saved report remains separate. Validate real API access after deploying to the dashboard only. To disable, remove GOOGLE_ADS_CUSTOMER_ID from the dashboard environment. No customer-facing service changes.

## Detailed website acquisition

The four website tabs include read-only GA4 acquisition channels, engagement by source, campaigns, first acquisition sources, new/returning sessions, landing pages, and referring domains. Referring domains represent page-view referrers, including internal navigation; they are not distinct visitors. Only hostnames are retained, and landing paths and campaign labels are sanitized. Optional reports use two bounded batch requests and preserve core metrics if unavailable. The browser-only UTM generator sends no data and requires a public HTTPS destination; use non-personal campaign names. No website changes or additional credentials. GA4 does not expose visitor IP addresses. Any separate IP reporting requires authorized access to existing host logs and a distinct privacy/retention review; this feature does not collect IP addresses.


## Publishing and YouTube integration (development only)

New owner pages: /apps/amazon-kdp and /apps/youtube-content. Both appear on the portfolio overview. No changes to the RouteCast app/backend, existing integrations, or production Render configuration.

**YouTube**: Enable YouTube Data API v3 and YouTube Analytics API in an authorized Google Cloud project. Create an OAuth client, obtain the channel owner's offline OAuth consent/refresh token with youtube.readonly and yt-analytics.readonly scopes, and configure YOUTUBE_CLIENT_ID, YOUTUBE_CLIENT_SECRET and YOUTUBE_REFRESH_TOKEN as private Render environment values. Optionally set YOUTUBE_CHANNEL_ID to the expected channel ID; enable YOUTUBE_MONETARY=1 only after separately consenting to yt-analytics-monetary.readonly and verifying revenue eligibility. Never paste tokens into GitHub/chat. The reports retrieve channel metrics, daily views/watch time, top 50 videos by period views and 50 recent uploads (including new uploads with analytics not processed yet); results are cached five minutes. Periods are 7/30/90/365 days. Views in the selected period and lifetime views are different. Made-for-kids restrictions and analytics delays are respected; unavailable data is not zero. No public API key or existing GA4 service account can substitute for channel owner OAuth. Portfolio only reads existing cache, never calls the external APIs.

**KDP**: No verified official live sales API. Import unmodified English-language CSV or XLSX reports from https://kdpreports.amazon.com/ using the authenticated upload form. Configure a dedicated MongoDB connection in KDP_MONGO_URI, limited to read/write of hildreth_owner_publishing.kdp_report_snapshots. Do not reuse app production database credentials. Import full Orders history covering all titles and marketplaces; separately import a paperback royalty export containing title, ASIN/ISBN, marketplace, net/sold/refunded units, currency, royalty amount and royalty date when available. The importer supports recognized headers/sheet names and rejects unexpected schema rather than guessing. Current actual KDP export variants require verification with the owner's real samples before production. Select the actual export date range. Each full export replaces its previous snapshot atomically; a narrower range is rejected, and repeated uploads do not add sales a second time. Verify that filters include all titles, formats relevant to the report, and marketplaces, and compare coverage dates before comparing orders and royalties. Sales are matched by ASIN/ISBN, not a guessed title. Empty recognized reports can represent zero recorded orders within the declared coverage, but missing reports show unavailable. Multiple currencies stay separate; reported royalties are not payments received. No polling of KDP, password storage, scraping, or automatic sales feed. Storage persists across dashboard restarts. New titles appear when imported; the initial two titles are noted in the publishing page. Orders include shipped print units and may be delayed.

**Release gate**: install requirements, run python -m py_compile owner-dashboard/dashboard.py owner-dashboard/publishing_view.py and python -m unittest discover -s owner-dashboard -p 'test_*.py' -v in a private Codespace. Review auth and CSRF upload behavior, overlapping export replacement, source failure behavior, and actual KDP sample column mappings. Authorize the correct YouTube channel and compare counts in Studio. Verify KDP totals with KDP Reports; verify persistence and least-privilege storage. Review existing dashboard regressions, then obtain owner approval before merging into routecast-owner-dashboard-v1 or deploying. Do not change production secrets or deploy from this development branch.

Owner-confirmed first video: https://youtube.com/shorts/SEXedd-UnO4 (The Boparoo Wiggle Dance, Bella & Mango). Channel label: Boparoo Buddies. The video ID is explicitly included in the metadata lookup and its returned channelId must match the authorized channel before reports are displayed. Channel ID itself remains unverified until owner OAuth is authorized. All subsequent videos are discovered from channel analytics and recent uploads.

## Emergent VPN customers and daily Android download summary

The Emergent VPN customer page shows summary cards (genuine customers only), Eastern Time dates, recorded subscription/trial start and expiration, plan, billing platform and one of: Paid, Trialing, Expired, Complimentary, Registered – No Subscription, Needs Verification. Paid requires an active Google Play or Apple subscription recorded by the backend as production; anything unverifiable is Needs Verification. Missing dates show "Not recorded". Known test and reviewer accounts (sandbox subscriptions, reserved test domains, and exact addresses in the optional VPN_TEST_ACCOUNT_EMAILS comma-separated variable) are counted separately and excluded from customer statistics. No account is labelled spam. Read-only; no customer records are written.

Daily Android download summary: set VPN_DAILY_SUMMARY=1 on hildreth-dashboard (also requires EMERGENT_CUSTOMERS_URL/KEY, and the VPN backend with SMTP and OWNER_ALERT_EMAIL configured). After 8:00 AM Eastern the dashboard posts yesterday's figures to the backend, which emails emergentvpn@gmail.com once per date. Google Play figures come from the Play Console install statistics in the existing PLAY_EARNINGS_URI bucket (stats/installs/installs_com.emergentvpn_YYYYMM_overview.csv, Daily User Installs, usually delayed, Pacific Time). Google Ads figures are attributed install conversions for the Android app campaign. The two are reported separately and never added together; unavailable data is not shown as zero. The Play installs path is derived from the documented Play Console export layout and must be confirmed against the live bucket.


### Additional YouTube channels and KDP reporting

The YouTube page has a separate selector for Boparoo Buddies, RouteCast Weather,
Unfortunately Alive (@UnfortunatelyAliveStories), and Travel Nursing Secrets
(@TravelNursingSecretsRN). Existing Boparoo `YOUTUBE_*` environment variables
are unchanged. For the additional channels, provision the following private
Render environment variable prefixes, respectively:

- `YOUTUBE_ROUTECAST`
- `YOUTUBE_UNFORTUNATELY_ALIVE`
- `YOUTUBE_TRAVEL_NURSING`

Each prefix requires `_CLIENT_ID`, `_CLIENT_SECRET`, `_REFRESH_TOKEN`, and
`_CHANNEL_ID` (the verified YouTube channel ID, not the handle).
Use offline read-only OAuth consent separately for each selected channel.
The OAuth client can be reused where the Google project permits it; never
reuse another channel's refresh token or place credentials in source control.
Optional `_MONETARY=1` requires monetary read-only consent. Verify each
channel's identity against YouTube Studio before trusting analytics. Missing
or unauthorized channels show explicit unavailable status; cached metrics are
isolated by channel and period.

KDP is a separate data source from Amazon Ads. The KDP page requires a private
`KDP_MONGO_URI` and an original Orders report and paperback royalty report
from https://kdpreports.amazon.com/. Import each with its full date coverage.
No Amazon Ads API approval or YouTube connection populates these reports.
The page now explicitly identifies missing imports and lists the known titles;
the registered titles are not evidence of sales. Verify actual exported column
headers before relying on import coverage. Never represent missing data as zero.
