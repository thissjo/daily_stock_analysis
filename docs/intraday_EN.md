# A-share intraday watch

Open **Intraday** in the Web sidebar (`/intraday`). It uses the portfolio ledger and shows the three initial watchlist symbols plus the selected CNY A-share account's holdings. A visible page refreshes quotes every 45 seconds and shows their source, provider timestamp, and status. Missing or stale timestamps and quotes older than 120 seconds suspend the affected valuations and alerts.

Enter each account’s margin debt, broker collateral ratio, other net assets, and break-even target. The server saves these values across browsers. Estimated equity is position value plus other net assets less margin debt. Update the break-even target after cash transfers. Holdings day move uses current quantities and the previous close.

In-page price and percent-change alerts run while the page is visible and the trading calendar reports an open regular session. A rule fires once until a fresh quote leaves the trigger range. The server stores the rules and latest trigger. For notifications after closing the page, configure the existing Alert Center and its background worker.

If the server has no saved settings, the first sync imports existing settings from the current browser. All visitors who can sign in to this DSA instance share the same settings.
