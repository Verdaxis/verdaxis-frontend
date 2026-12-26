# Architecture

## Scope and stack

This repository is the Verdaxis React single-page application. It serves localized public pages and the protected buyer/supplier platform. The stack is React 19, TypeScript, Vite 7 (Node 24), react-router-dom 7, Tailwind CSS, Mapbox GL JS, Leaflet, Recharts, i18next, and Vitest.

## Runtime topology

| Target | Static frontend | API and database | Release control |
|---|---|---|---|
| Production | Vercel | EU production host | Protected Vercel workflow with an approved canonical `staging` SHA |
| Staging | Caddy on the shared VPS | Shared VPS staging services | Host-side atomic publisher after staging CI |

Production is not served from the shared VPS frontend directory. On this branch, `scripts/deploy.sh staging` creates a checked staging artifact. The reviewed host publisher builds from the exact accepted `staging` commit, atomically exchanges the static directory, runs live smoke, and only then aligns the staging checkout.

## Bootstrap and dependency flow

```text
index.html
  -> src/index.tsx
  -> src/App.tsx
     -> Theme/Auth/Abilities/MarketSupport/Toast/Notification/Tutorial providers
     -> BrowserRouter
        -> AnalyticsProvider
        -> RouteMetadata + PublicMarketSync + TradeNotifier + AppRoutes
           -> localized public routes
           -> auth and onboarding routes
           -> /m/* guard chain (ProtectedRoute -> RequireOrganization -> RequireProfile)
              -> lazy MobileDeskShell (no MobileDesktopGate)
           -> /app guard chain
              -> ProtectedRoute -> RequireOrganization -> RequireProfile
              -> MobileDesktopGate -> DashboardLayout (lazy shell)
                 -> Layout -> Sidebar (with Feedback) + Header
                    -> Header row starts with the lazy DeskLauncher (desktop Side-Desk drawer when the Desk is enabled)
                 -> retained BuyerMap or nested Outlet workspace
                 -> Marketplace / ForwardCurveWorkspace / other views
                    -> services/api.ts -> readCache/authToken
                    -> production or staging API
```

`src/types.ts` supplies the shared route, market, order, and API model vocabulary. `PAGE_SLUGS` connects the legacy `Page` type to real URLs. `src/components/layout/sidebarConfig.ts` is the visible primary navigation list. A component render case alone does not make a workspace reachable. `src/api/` holds the decimal boundary: `decimals.ts` converts one wire decimal, `mappers.ts` maps each wire shape to its app type, and `contract.ts` names the generated wire types the mappers read. Non-decimal auth, catalog, notification and order metadata types derive from those aliases; `OwnedOrderBookOrder` requires owner metadata for `/orderbook/my`, while `OrderBookOrder` keeps an optional compatibility view pending the public/owner consumer decision.

## Route and workspace rules

- Public pages use `/:lang/*` and `PublicLayout`. Legacy unprefixed public paths redirect to a language route.
- `/app` is protected and organization/profile gated. The authenticated shell loads at that boundary. Its sidebar order form loads and mounts only after a BID or ASK action, under a separate Suspense boundary. The desktop workspace is available at widths of 768 px or more; `MobileDesktopGate` blocks narrower viewports. Platform admins can bypass organization onboarding.
- Bare `/app` restores the last accepted page. Nested routes are the source of truth; the `Page` type remains for sidebar state, session restore, analytics, and smoke selectors.
- Marketplace slices use `/app/m/:product/:port/:window`. Invalid slices return to `/app/marketplace`.
- A buyer compliant-cost card can lead with a reviewable full-volume recommendation or a wait reason from the screened order book. The review action sends only the stored card ID in the scoped Desk turn; the backend prepares a short-lived pending bid. It never confirms. The Profile tab saves opt-in split and freshness preferences only while `/api/desk/capabilities` reports `procurement_enabled: true`; a server without that field hides them and a save leaves the stored values alone. On a server that sends no `recommendation`, the card shows only the cost ranking. When one is sent, the recommendation card shows extra delivery charge assumptions before recommending a split.
- The mobile Desk uses `/m/*` (`/m/desk`, `/m/orders`, `/m/profile`). It has the same sign-in, organization and profile guards as `/app`, but no `MobileDesktopGate`, because it is built for phones. A bare `/m` redirects to `/m/desk` before the guards. Only this route adds the PWA manifest link and registers `public/sw-desk.js` (scope `/m/`, so it never controls `/map/*`; shell files only, never `/api/*`, and never a response that was redirected or whose final URL is off its allowlist). The desktop workspace loads `DeskLauncher` lazily; it shows the Side-Desk drawer button only when `/api/desk/capabilities` reports the Desk enabled, and never in an assisted (Market Support) workspace. It asks again each time the tab becomes visible, so turning the Desk off hides an open drawer; while a check runs, the last answer stays in force. A push notification opens `/m/desk?event=<id>`, and the Desk feed scrolls to and highlights that event or artifact.
- The mobile Desk uses `/m/*` (`/m/desk`, `/m/orders`, `/m/profile`). It has the same sign-in, organization and profile guards as `/app`, but no `MobileDesktopGate`, because it is built for phones. A bare `/m` redirects to `/m/desk` before the guards. Only this route adds the PWA manifest link and registers `public/sw-desk.js` (scope `/m/`, so it never controls `/map/*`; shell files only, never `/api/*`, and never a response that was redirected or whose final URL is off its allowlist). The desktop workspace loads `DeskLauncher` lazily; it shows the Side-Desk drawer button only when `/api/desk/capabilities` reports the Desk enabled, and never in an assisted (Market Support) workspace. It asks again each time the tab becomes visible, so turning the Desk off hides an open drawer; while a check runs, the last answer stays in force. A verified push notification opens `/m/desk?event=<id>`, and the Desk feed scrolls to and highlights that event or artifact.
- `DeploymentUpdateNotice` compares the HTML entry hash at startup, on visibility return and every five minutes. A modal hides the notice from focus and pointer input. Narrow or short screens also defer it while the user types. Later hides only the current release in this document. A later build can still be offered. Refresh is a manual reload.
- Lazy page imports share a timestamp in session storage. Before any interaction, an online browser with a working guard can try one automatic reload in 60 seconds. A mounted `DeskDraftScope` closes that boot window for this document, even after the drawer closes. Subsequent module failures offer a local retry without unmounting the editor. Vite caches failed CSS preloads, so a missing stylesheet calls for a deliberate refresh after saving. The trade alert listener and other background imports use a dismissible notice outside the page flow.
- Desk opens on the conversation. The mobile and drawer headers host **History** with a React portal from `DeskConversations`. The list keeps existing conversation IDs and drafts. **Start fresh** selects a clean context. A dot marks unsent work elsewhere without showing its text. A first visit without history has no picker.
- An ordinary recent read can request up to four earlier orders. With `X-Desk-Keep-Recent: 1`, the client accepts `kept_recent: true` only alongside validated earlier pairs and 100 recent events when subtracting the pairs would hide a clarification. Page from the first recent event. Keep earlier orders mounted across overlaps. When the pairs fill the entire remaining gap, the paging button disappears unless a disputed order still needs verification. A rejected preflight falls back without optional headers.
- Quick clarification replies depend on the question and its linked user message still being among the last 24 conversational events. System and feed rows do not count. For earlier questions, a choice copies only the question and chosen option into an empty editor. A separate Send starts a new typed turn. The exact interrupted option keeps its original client turn ID.
- When the server advertises `clarification_guard`, send a saved card’s event ID, artifact ID and zero-based option index with the quick answer. Keep the reference on retries. After `DESK_CLARIFICATION_STALE` read the same thread again, preserve the editor and let **View question** focus that exact choice. Wait for another action. A pending ID that has no match after the recovery reads permits an explicit retry only for the matching option. A refresh cannot switch the active account or resume a call.
- A short answer quotes its question if another message intervenes or the message contains multiple cards. Match the thread, option ID, exact label, source order and any saved clarification reference. Duplicate IDs or conflicting references cannot identify a question. An ordinary typed message containing the same words stays independent.
- If the preceding assistant turn asked the same question for a different request, use the original single-line typed request when it fits in 80 code units. Keep the question for attachments, earlier choices and longer requests. Never truncate the terms. The quote focuses the original choice group in the current log. **Back to reply** and Escape target the same answer across the transition from sending to saved, without taking focus from the editor.
- When another tab answers a card first, the existing conflict refresh displays the saved choice. Preserve the editor and do not invite another send. If the other attempt fails, allow the exact recorded choice to resume using its original ID. A rejected alternative requires a separate draft.
- In an empty call, `VoiceCallBar` uses the space above the controls for the current spoken exchange once words arrive. With chat history present, keep the compact view. Follow the latest words until the caller scrolls up, reset at the next question and keep a focused draft visible as the keyboard changes height.
- Remember an interrupted ladder by owner, thread, event and group UUID for up to 30 minutes. The reload hint cannot authorize any action. Match the original ladder and require a complete, explicit group read with consistent origins, terms and distinct receipts before another review. A background list may update progress only.
- `prepareChatTimeline` indexes one ordered chat snapshot for reuse as price alerts arrive. Merge by the next commit from each thread with timestamp and thread ID as tie breakers across threads. Keep the general merge for mixed or unordered input. Only a checked alert subscribes to the editor through `PriceQuestion`.
- A user-initiated spot check can point to one unambiguous pending typed order from this conversation. Pair offers with buyer bids or bids with supplier offers for the same port, product and window. Use decimal subtraction, preserve the original IDs and drop the link on expiry, conflict or settlement. Navigation never submits the draft.
- View the rule behind an automatic order only from a verified feed receipt. Require the same mandate ID, kind, product and delivery point on read. Keep the rule out of routes and history. Changing account or support context invalidates the visit. Opening a rule cannot change it.
- An older receipt requests its exact rule with a twelve-second deadline. Only an older server rejecting the new filter allows a bounded list fallback, still with an exact ID match. Return focus to the original receipt once in the same conversation. A different account or support session cancels the visit.
- During approval keep one account-scoped reference per in-flight proposal or monthly group in tab storage. The selected conversation is a separate hint. Guard an exact Last Look in the feed without following its private thread. Drop references on settlement, expiry or account exit. If storage fails, the current history entry remains a fallback. A leaving document skips proposal invalidation and a cached one waits for restoration.
- Put the checked price first and keep an exact, uniquely matched order link. Collapse a receipt sentence only if the single automatic receipt fully accounts for it. Orders can lead back to an interrupted monthly approval by its scoped origin, without checking status or replaying an action.
- Vela’s header pairs two sails with a serif wordmark. The seven bars appear while the audio context is running with queued output. Interrupting the reply clears the bars. Reduced motion keeps them still. The opening question stays in place while a starter fills the editable draft. The hedge reply leads with the spread and hedged cost. Details exposes quantity, quote source, costs and arithmetic. Try quotes uses exact decimal comparisons and replaces the totals locally until the user closes it. The stored reply and draft stay unchanged.
- The conversation header identifies Vela as the AI assistant. Orders and Profile keep the product title. `DeskFeed` names speakers for assistive technology, including the pending question. Proactive updates keep their date and source. An accompanying written answer can collapse a live offer table, live spread or trade digest into a labelled disclosure. Demo data, incomplete comparisons, actions and alerts stay visible. The menu leads to Orders, mandates, profile and cookie settings. History is directly accessible when available. In `DeskComposer`, the plus button opens the separate quote field or, while typing, offers forwarding and calling. The primary button switches from Call to Send when text is ready. Turning it off keeps the draft locally and excludes that text from the request.
- A mandate reply records drafting. The card carries the current state and the review shows the limits before the user activates. An empty order book is a snapshot. Placement can still trade immediately. Ladder review retains each monthly price and the separate submit action.
- Group visible chat rows by local calendar day only when multiple dates are present. A dated proactive card supplies its own date. Anchor paging to the message body so moving a date above a prepended message preserves reading position.
- **Earlier updates** starts at the oldest item of the first contiguous feed read. The backward cursor stays independent of the stream checkpoint, isolated notifications and chat history. An owner-scoped request can advance that cursor once, only after checking event and sequence identities. Cached pages can be revealed after visiting Orders. Each dated alert keeps its accessible heading. A validated price alert marks the order book as live at the time of the alert.
- The stream token, handshake and each feed read have independent ten-second deadlines. A visible tab can finish a pending HTTP recovery while the stream reconnects. Hiding pauses the next page. A sign-out cancels outstanding reads. An explicit older-page failure leaves the cursor available to retry.
- A first visit uses `only_if_empty` with its original UUID when the server advertises both `idempotent_thread_creation` and `first_thread_guard`. An explicit fresh start omits that creation guard. A new message or call on a displayed empty chat also sends `expected_seq: 0` on supporting servers. On a conflict, reject the send or call, load the conversation separately, and wait for another user action. Never substitute another thread ID into a request in flight. Keep the original draft separate from the destination's own draft.
- An idle, mounted Desk reads the active thread's missing events when the tab becomes visible again, returns online or is restored from the page cache. This read shares the same cursor as voice and reply recovery. It never creates a thread, sends a turn or changes the selected chat. Notification events remain a separate stream. Seeing an alert on screen does not add its text to a model prompt.
- An in-flight turn owns its own history check. After 45 seconds it waits for a visible, connected tab and looks for the same client turn in the same thread. A timeout, network failure or 5xx on that read allows one further read after an interruption and return, including one during the read. The original send remains live. A saved answer or the original response settles the turn once.
- Just before a chat approval POST, record only the account scope, thread, event, proposal and timestamp in the current navigation entry. A full reload within ten minutes locates the original card through authenticated history, falling back to complete history when a settled card left the recent page. An interrupted message in the same thread keeps its scroll position. A pending or unknown outcome stays locked until a matching read or settlement. A different account, stale entry or other explicit navigation cannot trigger a write.
- A streamed order receipt can settle a single ladder row. It does not establish the quantity or price of the other rows. If the last placement is newer than the remaining terms, the next review reads that group once. An older response cannot authorize the remaining orders. A complete, matching list that started after the placement already satisfies this check.
- A ladder row can appear expired while a placement admitted earlier is still committing. A matching confirmation with an order ID can correct this projection, including in a repeated history event. Keep the reviewed terms, respect a rejection and never replace a recorded order ID.
- A passkey challenge read has a twelve-second deadline independent of the authenticator prompt. Four seconds after an authorized group placement starts, Back to Desk can dismiss the dialog while the placement continues. Retain its claim until the result or follow-up status check. The client waits one minute per reviewed pending row and uses a separate four-second group read on an ambiguous failure. Never repeat the write automatically.
- During group placement, render matching receipts from the group’s progress snapshot. Keep the reviewed rows and action claims unchanged. Block discard from Orders while placement or status recovery is in flight, and recheck the same guard at the write boundary. Release a row for discard only once it is known to be pending.
- The voice gateway can send a terminal error frame before the socket closes. During dictation, lost audio, unconfirmed words or a failure after Stop route to the draft's interruption notice. Only confirmed text enters the draft. Calls and setup errors keep their specific messages.
- During Send, the conversation draft remembers if another dictation has claimed the cleared fields, even when no words have arrived. On failure the earlier turn then stays in the unanswered-message review with its own quote and client turn ID. The marker lives only in memory and clears when the send settles.
- First-time profile setup keeps the requested mobile Desk tab and optional alert ID only for the same member and organization. A successful save reloads the profile and rechecks normal route permissions.
- **Check latest price** reads the market of a saved price alert. `api/alertPrice.ts` verifies the event, artifact, original exact terms and inclusive comparison before `DeskPriceCheck` displays a dated observation. A new check clears the previous result. Leaving the card cancels the request. Older alerts stay readable. This action makes no chat submission and never changes a draft or order.
- Profile → Notifications records explicit enrollment in IndexedDB. `src/services/deskPushBinding.ts` and `public/sw-desk.js` share the record. A random revision distinguishes overlapping registration attempts. The record stores digests of the endpoint and owner and the server binding. The worker checks that binding before showing a personalized message and the revision again on click. A change of user, organization or role requires a new opt-in even when the browser keeps its push subscription. Browser permission alone cannot enrol a new owner.
- The sidebar lists Command Center, Intelligence Map, Marketplace, Forward Curve, Watchlist, Analytics, and Trade History. Settings and Admin are separate footer/admin entries.
- Buyer and Supplier modes share the main destinations. They change the Command Center content and the primary action to BID or ASK. The Command Center is a customizable widget grid (see Customizable home).
- Marketplace owns catalog resolution, product counts, paged listings, orderbook depth, and the user's orders. Forward Curve owns market-period monitoring and selected-slice evidence. It opens Marketplace for order inspection or entry.

## Security and state boundaries

**Authentication.** Access tokens stay in memory. Refresh uses the backend HttpOnly cookie, then `/auth/me` validates the session. Public market reads use an exact GET allowlist; private requests carry the bearer token. `services/authTabSync.ts` shares only a `logout` or `identity_changed` event type over a feature-detected `BroadcastChannel`; a receiving tab runs its local clear without calling `/auth/logout` or re-broadcasting, and an `identity_changed` peer event also blocks silent cookie restore. It also shares user activity, so the 30 minute idle logout in `AuthContext` fires only when no open tab has seen input for the whole timeout: each tab sends an `activity` message (an event type and an epoch-ms timestamp, throttled to one per 30 seconds), and a receiving tab moves its own wall-clock deadline without re-broadcasting. The timer re-checks that deadline when it fires, so a tab that slept does not log out while another tab was active. Without `BroadcastChannel` each tab keeps its own idle timer. Email verification saves the optional onboarding survey in guarded local storage through `services/onboardingSurvey.ts`. Once `AuthProvider.login` accepts a profile, it starts a non-blocking authenticated survey submission only for the same email. A successful submission or a 4xx clears the saved answer; network and server failures leave it for the next sign-in. This best-effort API call does not emit a global rate-limit error.

**Authentication transitions.** A refresh `409 REFRESH_ROTATION_IN_PROGRESS` keeps the session and shares one delayed retry across callers. The delay must be finite and at most five seconds; a repeated conflict stays unavailable. Login uses `AUTH_EMAIL_UNVERIFIED`, with message matching only for responses without a code. Registration accepts email-first `202 check_email`; verification can pass its registration token to the existing organization form. Pending registration verification authorizes organization completion, not account sign-in. Organization completion shows the check-inbox/resend screen for the new account verification email. Transitional Python responses retain their older flow. See `docs/refactor/auth-client-smoke.md` for the disposable login/refresh/logout journey.

**Market Support.** The admin remains the authenticated principal. The browser persists only an opaque context id. `MarketSupportContext` rehydrates server state and expires it; `api.ts` sends the context header only to the narrow customer route allowlist. Capability discovery recognizes `MARKET_SUPPORT_LISTINGS` and `MARKET_SUPPORT_AUTHORIZATIONS`, while the server eligibility result remains authoritative. Entry requires an approved `REAL` organization and an `ORDER_CREATE`/`ORDER_CANCEL` scope. Both assisted BID and ASK use `OrderPlaceModal` and `MarketSupportFinalConfirmation`. Unsupported mutations and trade execution stay blocked.

**Cached reads.** TanStack Query owns Marketplace catalog, listings, counts, owned orders, pricing overlays, and OrderBook snapshots. Feature adapters call the retained API client with `cacheOwner: 'query'`, bypassing legacy value and pending storage; `src/api/` remains the decimal boundary. Query-owned catalog responses also prime the legacy reference cache for the external order modal. `readCache.ts` remains transitional storage for unmigrated views, not a second cache in front of feature reads. Both private key families include auth generation, accepted account/organization, and assisted context. Scope changes detach pending private reads and remove private Query entries; late results cannot restore an obsolete scope.

**Refresh ownership.** API writes mark matching keys stale at mutation start and schedule one active visible refresh at settlement. The invalidation bridge shares the public market batch and retains one dirty rerun for events received during a read. A batch needs no extra read only when that read started after the batch's last committed event. The pricing overlay is keyed by settled ASK ids and stays outside generic market invalidation. The external order modal refreshes My Listings explicitly on close; placed orders and the take dialog's two-second success display rely on the bridge, not a second explicit read. Hidden/inactive keys stay stale without a fetch; visible fallback intervals remain 60 seconds for listings/counts and 10 seconds for depth.

**Shared streams.** `hooks/useSSE.ts` subscribes to `lib/sse/streamManager.ts`. The manager owns one physical public connection per channel and one private trades connection per accepted scope, invalidates reads and maps trade payloads once, then fans out to existing consumers. Legacy views already use this shared transport without moving their REST state to Query. Final unsubscribe closes the source and clears pending token/reconnect work; no prices subscriber was added.

**Decimal boundary.** The backend serializes `Decimal` as a JSON string. `src/api/decimals.ts` converts each one (`parseWireDecimal`, `requireWireDecimal`), and `src/api/mappers.ts` applies one mapper per wire shape — typed from the generated wire types in `src/api/contract.ts` to the app types — at every entry point: each `services/api.ts` method, the public ticker's direct fetches in `data/fuelPrices.ts`, and the trade stream in `useSSE`. A component therefore never sees a wire string. Money and unit prices render with `formatUsd` and quantities and measurements with `formatQuantity` (`src/utils/numberFormat.ts`), so no displayed text depends on how the wire spells a number (tracker decision 71). The cache stores raw wire bodies and every mapper runs outside it. `docs/refactor/api-type-drift.md` records the entry points and the shapes still open.

**Intelligence-map summaries.** `BuyerMap` keeps its canvas across workspace changes, but each active period is a separate market-data lifecycle. A valid response from the current lifecycle can apply if it is not older than the latest successfully applied response, including after a newer request fails. A failure from the latest started request in that lifecycle keeps previously applied data visible and shows the market-data warning. Deactivation invalidates all pending responses.

**ECA zone geometry.** `src/data/eca-zones-web.json` (1.1 MB of web-simplified zone polygons) is emitted as a hashed static asset, not a JS import. `src/data/secaZones.ts` exposes its URL (`?url` import) and `loadEcaZoneCollection()`, which fetches and caches it once. `loadEcaLayers` awaits both the layer code and that data, so `BuyerMap` installs the overlay on `style.load` after first paint and keeps a single failure path (`ecaOverlayError`). Removing the dataset from the bundle cut the intelligence map's first-load JS by about 394 KB gzip; the asset keeps the same geometry and the `/assets/*` immutable cache header.

**Member offboarding (admin only).** The Users tab can end a member's access and hand over their trades through `OffboardMemberDialog` and `OffboardingTrades`. The actions render only for a signed-in `ADMIN` and only when the build sets `VITE_OFFBOARDING_ENABLED=true`, which is switched on together with the matching backend routes (see `offboardingAccess.ts`). The dialog reads the advisory preview (a frozen pending trade blocks the command), always sends `expected_organization_id` (explicit `null` for a detached member), asks for a new confirmation after a 409, and re-reads the preview (it carries the `offboarded_at` marker) after an uncertain result without ever repeating the command. The case reference is a ticket identifier (`CASE|REQ|SEC|TICKET` plus digit groups; `EVIDENCE_CASE_REF_PATTERN` in `api.ts`). Error text comes from the translated `offboard.errorCode.*` messages (`OFFBOARDING_ERROR_CODES` in `adminErrors.ts` lists every refusal code), never from server text.

**On-demand chart libraries.** Recharts is the heaviest workspace dependency and only two chart components use it: `compliance/FuelEuBarChart.tsx` (lazily imported by `ComplianceDashboard`) and `admin/product-analytics/TrendChart.tsx` (lazily imported through `LazyTrendChart`, used by the five analytics tabs). Both lazy boundaries reserve the chart's box (`h-52` / the `height` prop) so the layout does not move while the chunk arrives. Recharts therefore leaves the compliance and admin route chunks' static imports; the checker fails the build if any route statically reaches `vendor-recharts`.

**Orderbook snapshots.** `OrderBook` treats the bids, asks, and server `generated_at` value from one canonical market-slice snapshot as one dated view. It clears that evidence when the slice changes. If refresh fails, it keeps the last depth visible and labels its age and refresh failure. Query stores the snapshot under the canonical slice key. `useOrderBookSnapshot` registers the slice's ordinary and forced reads with `registerQueryRefresh`; `snapshotRequests.ts` never lets an older result replace a newer one when reads overlap. One forced resume read covers every freshness signal received while the tab was hidden, and a committed event that arrives during a read costs exactly one further read.

**Unknown order outcomes.** An intentional retry after `ApiOutcomeUnknownError` reuses the frozen reviewed request and idempotency key, including any Market Support confirmation. It proceeds only while the principal's auth generation and Market Support context match the reviewed execution context.

**Private stream recovery.** Only a private trade-stream `reset` with reason `subscriber_overflow` retains the last acknowledged replay cursor. `useSSE` still invalidates affected REST reads and delivers the reset callback before reconnect; other resets, `auth_revoked`, and user, organization, or Market Support scope changes clear the cursor. A connected public orderbook stream owns market recovery, so a private transport reconnect invalidates only private trade history in that case. If the public stream is absent or disconnected, private reconnect retains broad market invalidation and queues one public batch reconciliation for active Query reads and legacy refresh subscribers. Actual private trade events and resets always retain their market invalidation.

**Canonical products.** B30 (`c4cecebc-3d2d-5840-8021-57a9a11bc673`) and B100 (`74eb9cb5-f0e3-55f1-b82c-fe29b7c45bf5`) retain scalar biofuel contracts, fixed ISO specifications, whole-fuel CI methods and the 200 MT catalog minimum. UCOME_B100 retains its separate UUID, typed terms, 1 MT minimum and Singapore lane. Scalar biofuel suppliers enter through ASK declarations, not an undeclared direct take of a BID.
**Private order events.** The backend sends `order_created`, `order_updated`, `order_cancelled`, `orders_matched` and `order_expired` only to the private `trades:{org}` stream. `lib/sse/streamManager.ts` subscribes to them there (`services/orderStreamEvents.ts` lists them; `order_outbid` is not listed because the backend never emits it). `readCache.invalidateReadsForEvent` clears only the `orderbook:my` read for them, and the Query invalidation bridge marks only the My Orders query stale (no public read refetches). `TradeNotifier` turns them, and a `reset` or `reconnect`, into one debounced (500 ms) `announceOwnOrdersChanged()`; `useMarketplaceQueries` subscribes while the My Listings tab is open and refetches in place without a spinner; a failed read keeps the visible list. They raise no toast, panel entry or sound, and MyTrades and the Command Center ignore them, so trades and the watchlist are not refetched. Public listings and the order book still refresh from the public `market_invalidated` signal.

**Stream health and server status.** `lib/sse/streamManager.ts` handles the id-less `heartbeat` event (`{status, message, server_time}`) outside the data and control paths: it never reaches the consumer handler, the replay cursor, or read-cache invalidation, and a malformed payload is ignored. Each shared stream (one per public channel and per private scope, however many components subscribe) registers in the module store `services/streamHealth.ts`, and `useSSE` also returns the latest heartbeat; `hooks/useStreamHealth.ts` reads it with `useSyncExternalStore` plus a 5 s tick. Connection is aggregated as any enabled stream open: `live`, `stale` (a heartbeat was seen before but none for 75 s = 2 x 30 s cadence + 15 s margin; never judged if no heartbeat ever arrived), `connecting` (no stream has opened yet on this page; up to 45 s, because a server without the heartbeat sends its first bytes at its 30 s keep-alive), `reconnecting` (an open stream dropped), or `offline` (down past 45 s before the first connection or 30 s after a drop, or the browser is offline). Server status is the worst latest heartbeat (`operational` < `degraded` < `maintenance`); only open streams count while any is open, and remembered heartbeats expire after 5 min. No recent heartbeat means unknown. `layout/StreamStatusIndicator` (header) and `layout/ServerStatusBanner` (below the header, plain-text message, dismissible per status+message for the page session) read the aggregate.

**Server abilities.** `GET /auth/me/abilities` (backend `docs/user-abilities.md`) says which of 24 fixed actions the signed-in account may use and why not. `context/AbilitiesContext` (mounted inside `AuthProvider`) fetches it once per identity and holds a lookup map; `useAbility(id)` returns `{allowed, reasonCode, reason}` or `undefined` while unknown. `undefined` means "do not decide from abilities": a 403 (including a pending password change), network or 5xx failure, a missing route (older backend; not retried), or an unknown `schema_version` all leave the map empty, so every control keeps its previous behavior and no user is blocked by a failed load. The key `abilitiesSubjectKey(user)` covers id, role, organization, approval, email, KYC and password-change fields, so a changed profile refetches and one user's hints never show for another. `AUTH_IDENTITY_CHANGED_EVENT` and `verdaxis:auth-logout` clear the map, drop any in-flight answer, and force a fetch for the next sign-in. Organization, KYC and approval changes made elsewhere have no push event, so window focus or tab visibility refetches at most once per 60 s. Controls read denials through `hooks/useAbilityDenial` (`useAbilityGate`, `useAbilityDenial`, `useAnyAbilityAllowed`): a denied control is `disabled`, carries the reason in `title`, and shows `ui/AbilityDenialNote` where there is room. Reason text is `abilities.reason.<CODE>` in the `common` namespace (en and zh); an unknown code falls back to the server `reason`, then to a generic sentence. Market actions are not evaluated while an assisted Market Support context is active, because the server then judges the supported organization rather than the administrator. Abilities are hints: endpoints stay authoritative, and per-subject rules (order owner, trade party, order state) are not in the payload. No UI exists yet for `deliver_trade`, `pay_trade`, inventory, RFQ, or `amend_order`; the admin ids `view_audit_log`, `view_user_activity`, `manage_subscriptions`, `review_kyc`, `manage_commissions` and `market_support_access` only feed the Admin entry check.

**Trade alerts (sound and browser notifications).** Both are optional and set in Settings > Notifications. Sound is off by default. Browser notifications are on by default once the browser permission is granted, unless the user chose off (stored as an explicit `false`; `null` means no choice). They are stored per user in `localStorage` (`verdaxis_trade_alerts:<userId>`, `services/tradeAlertPreferences.ts`), not as a server preference: the backend accepts only fixed preference namespaces with no extra keys, and both choices describe one device (browser permission is per browser). `TradeNotifier` stays the only owner of the private `trades` stream; `App.tsx` loads it (and `Layout` loads the permission card) with `lazyWithRetry` after sign-in, so the alert code is not in the entry chunk; it renders inside `BrowserRouter` and passes each event, with its durable SSE id, to `hooks/useTradeAlerts`. Alerts cover `trade_created`, `trade_confirmed`, `trade_declined`, and `trade_auto_matched` (tones: needs action, done, declined; plain Web Audio notes, no files). The private stream also carries `price_alert_triggered` (the backend fired one of the organization's price alerts; payload `alert_id`, `product_id`, `delivery_point_id`, `direction`, `threshold_usd`, `price`, names): `TradeNotifier` shows a toast and a panel entry, `useTradeAlerts` plays the needs-action tone and, for a hidden tab, shows a generic notification that opens `/app/trades?tab=alerts`, and `services/priceAlertEvents.ts` tells an open Trade History alerts tab to reload its list. The event never invalidates market reads and, unlike `trade_created`, needs no server lookup because it goes to the whole organization. `trade_created` reaches both parties and does not name the initiator, so the winning tab asks `GET /trades/my?action_required=true` and alerts only if the trade is awaiting this user; a failed lookup means no alert. Confirmed and declined events also reach the party that caused them and carry no actor. So before MyTrades and the Command Center confirm modal send a confirm or decline, they call `services/ownTradeActions.recordOwnTradeAction(tradeId, event)` (and withdraw it with `forgetOwnTradeAction` when the request fails for certain; an unknown outcome keeps it). The record lives 60 seconds, is shared with the other tabs of the browser over a feature-detected `BroadcastChannel` (`verdaxis-own-trade-actions`; messages hold a trade id and an event name only), and `useTradeAlerts` skips the sound and the browser notification for a matching event. The toast and the panel entry still appear as the record of the event. Not covered: a teammate in another browser still hears the tone, and `trade_auto_matched` for the user's own order is not recorded because the order response carries no trade ids. The shared `AudioContext` is created on the first user gesture (or the Settings click), and every audio failure is silent. A notification is shown only when the tab is hidden and no peer tab claimed as visible; it carries generic localized text (no counterparty, price, or quantity) and a click focuses the tab and opens `/app/trades`. Permission is requested only from a user gesture: the sign-in submit (`LoginPage`, `AcceptInvitationPage`) calls `requestTradeAlertPermissionAtSignIn()` synchronously before any `await`, only while the permission is `default`, never awaits it, and swallows errors; the Settings toggle can still ask when the choice is open. A cookie-restored session never prompts by itself, and a granted or denied choice is never asked again. Safari and Firefox show the browser prompt only after a click, so `notifications/TradeAlertPrompt` (mounted in `Layout`, authenticated pages only) offers a small card, "Turn on notifications" or "Not now", at the bottom-left of the content column: beside the sidebar, under the status banner, clear of the bottom-right toasts and feedback button and the bottom-centre deployment notice. It never takes focus. `hooks/useTradeAlertPrompt` shows it only when the user is signed in, `Notification` exists and its permission is `default`, the user has not turned notifications off, it is not snoozed, no Market Support context is active, and 8 seconds have passed and the sign-in prompt (`whenSignInPromptSettled`) has finished. The turn-on click asks for permission directly; granted shows a brief confirmation (on through the default-on rule), denied hides it for good, and a dismissed prompt counts as "Not now". "Not now" snoozes 7 days; after 3 snoozes the card stops (`promptSnoozes` and `promptSnoozedUntil` live in the same per-user record). Other tabs hide it through `storage` events and a permission re-check on focus and visibility change. A denied or unsupported state leaves notifications off and is explained in Settings. No alert at all while a Market Support context is active. Each event is alerted once: `services/tradeAlertElection.ts` has every tab broadcast a claim (random tab id, visibility, opaque event key) over a feature-detected `BroadcastChannel`, waits 200 ms, and lets a visible tab beat a hidden one, then the lowest tab id; a tab whose key was already decided loses. Web Locks were rejected because a lock cannot rank visibility. Without `BroadcastChannel` each tab decides alone.

**Customizable home.** `/app/home` (`CommandCenter`, buyer and supplier) is a 12-column widget grid. The layout is the `dashboard` preference: `{"version": 1, "widgets": [{id, type, x, y, w, h}]}` (at most 24 widgets; `x` 0-11, `y` 0-199, `w` and `h` 1-12, `x + w <= 12`), validated by the Rust backend (`crud/preferences/dashboard.rs`; the type list `DASHBOARD_WIDGET_TYPES` in `utils/dashboardLayout.ts` must equal its `WIDGET_TYPES`). A user who never saved a layout gets the default, which is today's home exactly: quick actions, trade summary, needs attention, market radar, and for suppliers the demand feed, each full width and stacked. Nine widget types exist. Five are the home sections and are drawn by `CommandCenter` because they share its trade data: `quick_actions`, `trade_summary`, `needs_attention`, `market_radar` (hidden while an administrator acts for another organization), `supplier_demand` (supplier mode only). Four wrap existing views and load on first use (`dashboard/widgets.tsx`, `utils/lazyWithRetry.ts`): `forward_curve` (the full workspace; Forward Curve also stays its own page), `order_book` and `trade_tape` (the slice last opened in Marketplace, read from its `localStorage` selection through `readMarketplaceSlice`; an empty state links to Marketplace when none exists), and `my_trades` (the blotter in its embedded form). No widget adds a data endpoint. Compliance has no widget: its dashboard needs a ledger modal and scenario forms and is not in the sidebar.

`utils/dashboardLayout.ts` holds the model, the defaults, `sanitizeLayout` (drops unknown types, invalid or duplicate widgets and overlaps; a wrong version, or a layout that lost every widget, means the default; an empty list is kept as an empty home) and the editing operations. Rows are sized by content, so `h` is a minimum height of `h x 2.5rem` for the section widgets and an exact height (with inner scrolling) for the four wrapped views. Layouts stay packed and overlap-free (`normalizeLayout`): left and right shift a column, up and down jump over the nearest widget. Row spacing is the cell's bottom padding, which keeps the stacked default at the page's former 1.5rem rhythm. Below `md` the grid is one column in reading order (top to bottom, then left to right) and Customize is not offered. `components/dashboard/DashboardCanvas.tsx` is the grid and the edit mode: Customize, Add widget (picker of types not yet placed; at most one per type), Reset to default, Cancel and Save. Every move, resize and remove control is a named native button (no drag), previews are `inert`, focus returns to the pressed control after a reorder, and a polite live region announces each change. Edits apply to the widgets the current view mode can show.

`hooks/useDashboardLayout.ts` reads the preference through the shared session read of `useServerPreference` (`loadAllPreferences`, `updateCachedPreference`) and saves with `PUT /users/me/preferences/dashboard`. It does not use `useServerPreference` itself: that hook keeps a device-local copy and saves silently after a delay, while a layout needs an explicit Save with a visible result and no local copy that could outlive the server's. The backend namespace exists only in Rust. If the read fails, or the PUT fails (a Python backend after a Caddy rollback answers 404), the page shows the default or the edited layout, keeps edits in memory for the visit, and shows a dismissible, non-blocking notice. The layout is not read or saved while Market Support is active. The stored layout is one per user, not per view mode: a layout saved in supplier mode keeps `supplier_demand`, which buyer mode does not draw. Production builds hide Customize (`dashboardCustomizeEnabled`) until the Rust `dashboard` preference namespace is live in production; staging, local and test builds offer it.

**Staging FAME/catalog.** `UCOME_B100` enters the shared orderbook only when the catalog explicitly enables `ORDERBOOK` execution and delivery-point coverage. Its order terms live in `types/fameOrder.ts` and pass through the standard order API. The earlier supplier offers, RFQs and negotiations are retired: no screen or service calls their routes, and `src/tests/retired-indicative-routes.test.ts` fails if one reappears. `services/fameRfq.ts` and `types/fameRfq.ts`, `types/fameSupplierOffer.ts` keep only the shared declaration types and measurement mapping. This branch does not include the production identified-activity pipeline.

**Staging Bio-LNG/catalog.** `BIO_LNG` follows the same catalog and contract rules as B100: `ORDERBOOK` execution plus an explicit lane from `available_delivery_point_ids` (Rotterdam only at first), or the market stays closed. Its terms live in `types/lngOrder.ts`, are required on BIO_LNG orders, and carry the `side` discriminator (`LngAskTerms` or `LngBidTerms`). The public ask view withholds the scheme certificate number and the physical supplier name until a trade is confirmed, and exposes only `reseller` and `fueleu_recognition`. The server derives the generic ASK metadata (scheme, specification, feedstock, origin) from `lng_terms`, so the client never sends both. A direct take that fails the terms comparison returns `LNG_TERMS_INCOMPATIBLE`; the fixed names come from the bio-LNG contract addendum. BIO_LNG is exempt from the scalar carbon intensity, has no demo data, and never feeds `ci_pricing`.

**Market provenance.** Demo, live-order, confirmed-trade, benchmark, mixed, and no-data states remain distinct. Marketplace and Forward Curve use the same canonical product, delivery-point, and availability-window identity. The UI must not turn demo, history, or reference values into executable claims.

**KYC execution gate.** `AuthContext` exposes `execution_eligibility` from `/api/auth/me`. `Layout` renders `KycDeadlineBanner` for `KYC_GRACE`, `KYC_REQUIRED`, and `KYC_REJECTED`; it links to `/kyc` and shows the grace deadline when present. A blocked execution returns HTTP 403 with code `KYC_REQUIRED`; `isKycRequiredError` in `api.ts` detects it and `KycRequiredNotice` shows the localized reason with the same link in the order modal and the take and confirm actions. Cleanup commands (cancel, decline, deliver, pay) stay enabled.

## File map

```text
src/
  index.tsx                         React mount
  App.tsx                           providers, route tree, dashboard layout route
  routeMetadata.ts                  localized route metadata and static-head catalog
  types.ts                          shared UI and API domain types
  types/marketSupport.ts            assisted-workspace contracts
  types/fame{Order,Rfq,SupplierOffer}.ts
                                    staging UCOME B100 order and declaration contracts
  types/lngOrder.ts                 staging Bio-LNG ask, public ask, bid, snapshot
  types/abilities.ts                ability ids, reason codes, action-to-ability maps
  components/
    Layout.tsx                      authenticated shell
    layout/{Sidebar,Header,sidebarConfig}.tsx
    layout/{StreamStatusIndicator,ServerStatusBanner}.tsx  SSE connection indicator and server-status banner
    layout/KycDeadlineBanner.tsx    KYC grace/required/rejected deadline notice
    kyc/KycRequiredNotice.tsx       localized KYC_REQUIRED notice with /kyc link
    Marketplace.tsx                market/listings/orderbook workspace
    OrderBook.tsx                   depth and level interaction
    OrderPlaceModal.tsx             shared BID/ASK entry, including catalog-enabled B100 and Bio-LNG; every page loads it on demand (Marketplace fetches it shortly after opening)
    ForwardCurveWorkspace.tsx       monitoring matrix, chart, selected-period evidence
    BuyerMap.tsx                    retained authenticated intelligence map
    CommandCenter.tsx               buyer/supplier home views (owns the home sections' data)
    dashboard/DashboardCanvas.tsx   12-column grid and the layout edit mode
    dashboard/widgets.tsx           lazy widgets wrapping Forward Curve, order book, trade tape, my trades
    ui/InfoTip.tsx                  the "i" button that keeps an explanation behind hover, focus or tap; docs/design-system.md, "Fewer Words", says what may go behind it
    fame/                           shared UCOME B100 fields and readback
    lng/                            Bio-LNG ask/bid fields and readback
    rfq/                            shared FAME declaration readback
    admin/                          admin and product analytics workspaces
    admin/market-support/           eligible-organization entry
    admin/OffboardMemberDialog.tsx  admin-only member offboarding dialog and Users-table row actions
    admin/OffboardingTrades.tsx     admin-only confirmed/delivered trade list and responsible-person reassignment
    market-support/                 acting banner and final order confirmation
    public/                         localized public shell and components
  features/agent/components/         ability-gated buyer assistant panel below the Header; useAgentConversation resumes history and sends separate forwarded text. AgentMessageList renders scoped Query-backed draft cards and enables only the newest unanswered question. DraftCard confirms an open buyer draft through ConfirmDraftDialog (terms, total, open orders on the same market); the backend places at most one order per draft. The panel header bar starts a voice call (useVoiceCall; voice code in voice/, loaded on the first start): Live session with a backend call token, tool calls routed to the backend, each turn posted with both transcripts and one client turn ID (a post with an unknown outcome is sent again one time with the same ID; a turn with tool calls and no heard text waits for a late transcription until the next turn does work or the call ends, then is posted with heard "" and shows as "(voice request)", as the history returns it); Confirm stays a click
  features/agent/api/                private buyer assistant client, conversation/draft types and scoped query keys; voiceCallWire.ts holds every voice call wire shape, and voiceCallApi.ts (loaded only with the call code) calls the voice call routes
  features/desk/                    Desk v2 (greenfield; imports nothing from features/agent). api/: exact wire types (deskTypes.ts: DeskArtifact union with decimal strings), fetch client for /api/desk/* (deskTransport.ts holds the token transport; capabilities.ts is the launcher's only Desk import, so the workspace loads no other Desk client code; deskApi.ts; it checks each route's keyed envelope, such as `{threads}` or `{thread, events}`, and pages thread events) and passkey base64url helpers (webauthn.ts); artifactValidation.ts is the one artifact shape check that the voice socket, the live feed, the thread history and the turn answer all apply (deskApi.ts drops a failing artifact from each thread event and from the turn's artifact list and events); for order and ladder proposals it requires every field that the card formats or shows as a string (and string, null or absent for the optional ones); a cost ranking's `assumptions` must hold the route, ETS price, EUR rate and FuelEU target as strings and `reporting_year` as a finite number; a set flag (`accepts_orders`, `executable_market`, `certified_only`, `executable`, `is_cheapest`, `is_yours`) must be a boolean and a set count (`draft_count`, `trade_count`, `rank`) a finite number. hooks/useDeskDraft.ts keeps an unsent message; components/LoadError.tsx and fieldProblem.tsx are the shared retry message and field hint. components/: MobileDeskShell (/m/* three tabs), DesktopSideDesk drawer and its lazy DeskLauncher, DeskSession (DeskFeed + DeskComposer with a forwarded-text mode; the feed also shows the live proactive cards and receipts in order: events of one thread by `seq`, which follows commit order, and only events of different threads by `created_at`), OrdersMandatesPanel (proposals + MandatesPanel: create, pause, resume and revoke buyer mandates or supplier quote rules; mandateActions.ts signs every create, resume and revoke with a passkey step-up when the user has a passkey, never a pause; each `activate_mandate` challenge names its exact change: `create-mandate:<SHA-256 of the canonical terms>`, `resume-mandate:<id>` or `revoke-mandate:<id>`, and `client_request_id` is only for idempotency; the mandate proposal card uses its `artifact_id` as that ID, so a card mounted again repeats it), ProfileSettingsPanel (profile with brief schedule and quiet hours, TriggersSection, PushSection with Android and iOS Home Screen guidance, memory, PasskeySection with list, add and remove; a user who has a passkey signs the addition of another one with a `register` step-up with the target `add-credential`, and a removal with the target `revoke-credential:<id>`), SupplyProfilesPanel, artifacts/ (one card per artifact type; order and ladder cards place orders only after a live-order confirm dialog; the order card enables Confirm on `accepts_orders ?? executable_market`, marks an empty-book order as resting and closes its confirm dialog when the live feed settles the proposal; the Orders tab passes the stored proposal's flags, keeps a missing `accepts_orders` absent so an older server's `executable_market` decides, and treats a missing `executable_market` as false; the mandate proposal card activates only from a dialog; a passkey failure before the confirm request is sent raises ConfirmNotSentError, which places nothing). hooks/useDeskFeedStream.ts: the live feed `GET /api/desk/feed/stream?stream_token` (shared `/api/auth/stream-token`), run by the mobile shell and the open drawer only while the Desk is enabled, unpaused and proactive; it closes on unmount, sign-out, identity change and a hidden tab, reconnects after 1 s doubling to 30 s with a new token, and reads `GET /api/desk/feed` each time the stream opens (never before, so no event falls between the snapshot and the stream); a complete read records its newest event as the recovery checkpoint (an empty feed also counts as read), and after a gap it reads older pages back to that checkpoint, or to the last page after an empty feed; before the first complete read (a failed first snapshot), it reads back to the oldest event that the stream delivered, so a gap longer than one page is not cut to the newest page; the feed reads run one at a time, so a late first snapshot cannot overwrite a later read; a read that fails part way keeps the old checkpoint, so the next one reads every missed page, and a failed read runs again after 2 s (at most 5 times) while the stream stays open; a pass that stops at the 10-page limit keeps the old checkpoint and its cursor, and the next pass continues from that cursor after 1 s (or at the next open) until it reaches the checkpoint, then moves the checkpoint to the newest event of the first pass. Each open, also the first one after the drawer opens, makes the proposals and the mandates reload, reads the newest 200 proposals into the ladder store and the live proposal states, reads by `ladder_group_id` each shown ladder whose pending rows that page misses, and reads by `GET /api/desk/proposals/{id}` (at most 20 per refresh, first the ones that the last refresh left out, one at a time per ID, and at most 20 on their way at one time; the others wait) each single order that a card shows as pending and that page misses; an execution receipt does the same reads. Only the newest refresh records its page, so an older answer that arrives later cannot replace it. A card that mounts after that refresh ended, and that its page missed, is read by ID at once; a card that mounts while its page is on its way is read when it ends, also when it fails (after a failure every card that mounts is read by ID). A read by ID that is on its way when a refresh starts runs again when its answer is pending or fails, because that answer can predate the receipt. liveUpdates.ts keeps what the stream reported or a refresh read (feed events, proposal states that the thread's order cards show, also after they mount again; a final state never goes back to pending; a revision per resource that makes the Orders and Mandates panels reload; the feed checkpoint and whether a feed read completed, and before the first complete read the mark of a gap: a stream that had opened closed, also on unmount, with the oldest event it delivered, so a drawer that closes and opens again reads back as far as a reconnect does) and forgets it on sign-out; it also counts the single orders that mounted cards show as pending and tells the feed stream when a card starts to show one. push.ts: Web Push support detection, the wait for an active `/m/` worker before `pushManager.subscribe`, subscription body and the stored server subscription ID; PushSection reads the signed-in identity (`getAuthIdentity()`, the token subject) before the permission prompt and checks it, and the absence of a sign-out, after every wait; when the session changed, or the subscription keys are missing, or the server does not save it, it removes the browser subscription that this opt-in made (never one that another tab already held) and registers nothing. Sign-out cleanup lives outside the Desk in `src/services/deskPushSignOut.ts`, which AuthContext loads: a user sign-out deletes the server subscription while the session is valid, and every logout or identity change removes the `/m/` browser subscription, also when the Desk was never opened. ladderStatus.ts keeps each ladder's reconciled rows, its unknown-outcome guard and its running confirm-all claim across tab switches, so a card mounted again cannot send a second confirm-all; a proposals list applies only to ladders unchanged since the store sequence number read before the list request started, and to each row only when no later read already updated that row; a confirm-all released before its request was sent goes back to the local state before it and takes the row updates that arrived meanwhile; a card tracks its ladder when it mounts, so a streamed status change reaches a ladder that was never confirmed here, and a final row of its artifact counts as newer than every read on its way then, and the store keeps row changes that arrive before any card shows their ladder; the store forgets everything on sign-out or identity change. format.ts groups, adds and compares decimal strings without float conversion (the form limits use the exact comparison); pwa.ts adds the manifest and registers the service worker. voice/: the server-orchestrated voice client for `GET /api/desk/voice/ws?thread_id&mode=call|dictate&ticket` (voiceProtocol.ts: frame types, parser (it drops an artifact frame that lacks a list, object or ID its card reads) and the `ws:`/`wss:` URL from the API base; pcmAudio.ts: 16 kHz Int16 microphone capture through a Blob-URL AudioWorklet with a ScriptProcessor fallback (an audio context that does not start within 3 s is reported as blocked; `drain` hands over the blocks still on their way from the worklet and the last part frame), and a 24 kHz playback queue with `flush` for `barge_in`; voiceConnection.ts: owns the microphone, player and socket of one session and releases all of them, keeps a mute chosen before the microphone opens, drops microphone frames while more than 64 KiB wait in the socket buffer, sends the drained audio before `end_turn` on Stop, and reports a dictation whose last transcript did not arrive, or whose socket did not close cleanly with code 1000, as interrupted; useDeskVoice.ts: the state, timer (15 min), transcripts and live artifacts for DeskSession). The socket authenticates with a single-use ticket from `POST /api/desk/voice/ticket` (`{thread_id, mode}` → `{ticket, expires_at}`), which DeskSession gets for each session start; the voice socket refuses a `stream_token`, which only the feed stream and the other stream readers use. VoiceCallBar shows `VOICE_TICKET_INVALID` and `VOICE_TICKET_USED` as a failed start, and `VOICE_UNAVAILABLE` and `VOICE_BUSY` as voice being unavailable now. Voice has no confirm or order frame; dictation only fills the composer draft (the composer clears its draft when a send starts and puts it back only when the send fails and no new draft was started), and a call's words and artifacts show live in DeskFeed until the reloaded thread holds them; DeskSession reloads the thread after each call turn (the server saves a turn before it answers; it waits while a dialog is open or a card of the call is being edited or runs an action, because the reload mounts the turn's cards again), when a call ends and once more after 1.5 s for a late-saved turn. DeskFeed follows its end until the user scrolls up, and then offers "Latest messages"; it is a polite live region, except for the turns, captions and cards of a call, which Vela speaks. VoiceCallBar is one row while a call or dictation runs and takes no room without one (a screen reader still finds its status); only an error, a view that waits or an order card that waits makes it taller, and the composer below it never moves. hooks/useCallCards.ts decides where a call's pending order cards wait: below the conversation in VoiceCallBar (the default; they stay there after the call until they are settled or expire) or in the conversation (also on a screen of at most 500 px height, or without voice), a choice on the card kept in localStorage `verdaxis_velaCards`; a settled order card folds to one line in the conversation. A call beside the desktop workspace asks for `show_view` frames with `screen=1` (voice/screenView.ts); hooks/useVelaScreen.ts opens the named page or market through the app's own navigation and outlines it (voice/highlight.ts), and holds the view as a button when the user turned this off (localStorage `verdaxis_velaFollow`), a dialog, the tour or a workspace field is in use, or a lookup would leave a page with a form. It never fills in or submits anything. The open drawer sets `--vela-dock`, and Layout makes room for it from 1740 px. VoiceCallBar follows real capture and playback, not only the server state, and announces to screen readers only a reply that came without speech. Strings: lazy `desk` namespace
  features/marketplace/             Marketplace composition and unchanged presentation components; old component path is a re-export shim
    hooks/                          useMarketplaceSelection, useMarketplaceQueries, useTakeTrade, useCancelOrder
    api/                            Query keys/options and shared-client read/write adapters
  features/orderbook/               OrderBook workspace: components/, api/ (Query keys, options, read adapter)
  features/orderbook/hooks/useOrderBookSnapshot.ts
                                    Query-owned market-slice snapshot: registers its reads with the shared
                                    refresh registry, polls while visible, forces one read on resume
  lib/query/                        TanStack Query client, provider, keys and invalidation bridge
  lib/query/refreshRegistry.ts      per-key refresh lifecycle and registration; no bridge dependency, so feature
                                    hooks import it without loading the bridge
  lib/query/refreshCoordinator.ts   500 ms batching of freshness signals for the bridge (visible tab only)
  lib/query/invalidation.ts         bridge from read-cache and public-market signals to Query
  lib/query/snapshotRequests.ts     orders overlapping ordinary and forced snapshot reads inside one mounted slice
    context/                          auth, abilities, market support, theme, notifications, tutorial
  services/
    api.ts                          fetch client and response transforms
    authToken.ts                    in-memory access-token generation
    authTabSync.ts                  cross-tab logout, identity-change, and activity events
    readCache.ts                    scoped TTL cache and request deduplication
    fame{Order,Rfq}.ts
                                    staging FAME normalization
    lngOrder.ts                     Bio-LNG normalization without restoring redacted identity
    orderTerms.ts                   applies every product terms layer in one pass
    publicMarketSync.ts             shared market invalidation subscriber
    streamHealth.ts                 SSE heartbeat parsing, stream registry, aggregation
    tradeAlertPreferences.ts        per-user, per-device alert settings in localStorage
    tradeAlertSound.ts              Web Audio tones and the shared AudioContext
    tradeAlertNotifications.ts      Notification permission and display
    tradeAlertElection.ts           cross-tab choice of the one tab that alerts
    priceAlertEvents.ts             in-page signal: a price alert fired (Trade History reloads)
    orderStreamEvents.ts            private order event names and the debounced own-orders refresh signal
    ownTradeActions.ts              own confirm/decline record (60 s, shared across tabs) that silences the tone
    abilities.ts                    abilities response parsing and route-missing check
    analytics.ts                    optional consent-gated Umami adapter
  lib/sse/streamManager.ts           shared public/private transport, replay, token, reconnect and subscriber lifecycle
  hooks/useSSE.ts                    compatible subscription hook for feature and legacy consumers
    hooks/                            workspace readiness, preferences, home layout (useDashboardLayout), media query, trade alerts, stream health, watchlists, ability denials
    useScrollMemory.ts                scroll position and small view state per history entry, so Back and Forward return to the same place; a new page starts at the top
  utils/marketplaceSelection.ts      persisted Marketplace product/port/window handoff
  utils/dashboardLayout.ts          home layout model, defaults, validation, editing operations
  utils/refusalReason.ts            the server's own reason for a refused write, or nothing when it is not readable text
  utils/lazyWithRetry.ts            lazy imports that reload once after a stale chunk
  utils/brandImages.ts              srcSet ladders for the WebP brand images
  utils/                            market identity, slice URLs, axis and display helpers
  assets/fonts/                     self-hosted Latin/Latin Extended woff2 files
  assets/brand/                     right-sized lossless WebP brand images
  build/fontPreload.ts              pure builder for the webfont preload tags
  build/preconnect.ts               pure builders for the API/Mapbox preconnect tags
  locales/{en,zh}/                  lazy translation namespaces
  pages/                            auth/onboarding and public route pages
  tests/                            Vitest and React Testing Library checks
scripts/
  check-build-artifacts.mjs         static chunk/artifact inspection
  deploy.sh                         target-aware static build helper
  smoke-live.mjs                    external production/staging read checks
  smoke_navigation.py               local or deployed browser navigation
  journeys/                         refactor safety net (npm run smoke:journeys)
    run_journeys.py                 disposable backend + bundle + browser gate
    journeys.py                     the eleven journeys and their evidence
    browser_harness.py              API forwarding, Mapbox/font stubs, cookies
    screenshots.py                  same-look capture (record/compare)
    png_diff.py                     tolerance comparison; test_png_diff.py tests it
    seed.py, seed_orders.py         disposable fixtures (actors, ports, orders)
    baselines/                      committed screenshot set + manifest
.github/workflows/
  frontend-ci.yml                   tests, types, i18n, both builds
```

## Source-to-test locator

| Area | Source | Tests/checks |
|---|---|---|
| Routes and sidebar | `App.tsx`, `layout/sidebarConfig.ts`, `types.ts` | `app-routing.test.tsx`, `sidebar-config.test.ts` |
| Desk v2 (mobile `/m/*`, Side-Desk, artifacts, PWA shell) | `features/desk/`, `public/sw-desk.js`, `public/manifest.webmanifest` | `features/desk/**/__tests__/` (route gate exemption, bundle isolation, artifacts, client contract, passkeys, mandates, triggers, Web Push, live feed stream and deep link, service worker, voice socket and audio) |
| Marketplace presentation/selection | `features/marketplace/components/`, `hooks/useMarketplaceSelection.ts` | `marketplace-structure.test.tsx`, `marketplace-selection.test.tsx`, `marketplace-green-fuels.test.tsx` |
| Feature read contract and lifecycle | `features/{marketplace,orderbook}/api/`, `useMarketplaceQueries.ts`, `lib/query/` | `feature-api-contracts.test.ts`, `feature-query-options.test.ts`, `marketplace-query-lifecycle.test.tsx`, `query-client.test.tsx`, `query-invalidation.test.tsx`, `query-scope.test.tsx` |
| OrderBook depth and clock | `features/orderbook/`, `lib/query/snapshotRequests.ts`, `refreshRegistry.ts` | `orderbook-{structure,interactions,query-lifecycle}.test.tsx`, `snapshot-requests.test.ts`, `snapshot-freshness.test.tsx`, `refresh-lifecycle.test.ts` |
| Take/cancel and external order entry | `useTakeTrade.ts`, `useCancelOrder.ts`, `OrderPlaceModal.tsx`, `api.ts` | `marketplace-mutations.test.tsx`, `query-scope.test.tsx`, product take suites, `order-place-modal*.test.tsx`, `api-*.test.ts` |
| Shared transport and freshness fan-out | `lib/sse/streamManager.ts`, `hooks/useSSE.ts`, `services/publicMarketSync.ts` | `shared-sse.test.tsx`, `use-sse.test.tsx`, `public-market-sync.test.tsx`, `read-cache.test.ts` |
| Integrated journeys and request counts | `scripts/journeys/` | eleven journeys, nine screenshot comparisons, three candidate count samples; `docs/refactor/step8-verification.md` records gate status |
| Forward Curve | `ForwardCurveWorkspace.tsx`, `utils/forwardCurveAxis.ts` | `forward-curve-workspace.test.tsx`, `forward-curve-axis.test.ts` |
| Shared motion effects | `src/components/motion/` (rules in `docs/design-system.md`, Premium Motion) | `src/components/motion/__tests__/motion.test.tsx`, `toast.test.tsx`, `theme-wipe.test.tsx`, `dashboard-customize.test.tsx` |
| Intelligence Map | `src/components/BuyerMap.tsx` | `src/tests/buyer-map-i18n.test.tsx` |
| Market Support | `MarketSupportContext.tsx`, `types/marketSupport.ts`, `api.ts` | `market-support-*.test.tsx`, `api-market-support-context.test.ts` |
| FAME/catalog | FAME types/services/components and `Marketplace.tsx` | `b100-order-api.test.ts`, `marketplace-b100-take.test.tsx`, FAME component tests |
| Bio-LNG/catalog | LNG types/services/components, `Marketplace.tsx`, `OrderPlaceModal.tsx` | `lng-order-api.test.ts`, `marketplace-biolng-take.test.tsx`, `order-place-modal-biolng.test.tsx`, LNG component tests |
| Stream health | `lib/sse/streamManager.ts`, `useSSE.ts`, `streamHealth.ts`, `useStreamHealth.ts`, `layout/StreamStatusIndicator.tsx`, `layout/ServerStatusBanner.tsx` | `use-sse.test.tsx`, `stream-health.test.ts`, `stream-status-indicator.test.tsx`, `server-status-banner.test.tsx` |
| Trade alerts | `TradeNotifier.tsx`, `useTradeAlerts.ts`, `useTradeAlertSettings.ts`, `useTradeAlertPrompt.ts`, `notifications/TradeAlertPrompt.tsx`, `services/tradeAlert*.ts`, `Settings.tsx` | `use-trade-alerts.test.tsx`, `trade-alert-prompt.test.tsx`, `trade-alert-{settings,election,sound}.test.ts(x)`, `own-trade-actions.test.ts`, `order-stream-events.test.ts`, `trade-notifier.test.tsx`, `trade-history-alerts.test.tsx` |
| Server abilities | `AbilitiesContext.tsx`, `useAbilityDenial.ts`, `services/abilities.ts`, `types/abilities.ts`, `ui/AbilityDenialNote.tsx` | `abilities-parse.test.ts`, `abilities-context.test.tsx`, `abilities-ui.test.tsx`, `abilities-order-modal.test.tsx`, ability cases in `marketplace-green-fuels.test.tsx` |
| Customizable home | `CommandCenter.tsx`, `dashboard/DashboardCanvas.tsx`, `dashboard/widgets.tsx`, `useDashboardLayout.ts`, `utils/dashboardLayout.ts` | `dashboard-layout.test.ts`, `dashboard-customize.test.tsx`, `dashboard-widgets.test.tsx`, `command-center-trades.test.tsx` |
| Build | `vite.config.ts`, `check-build-artifacts.mjs`, `deploy.sh` | both target builds and artifact checks |
| Fonts | `src/index.css`, `src/assets/fonts/`, `src/build/fontPreload.ts` | `self-hosted-fonts.test.ts` |
| Brand images | `src/assets/brand/`, `src/utils/brandImages.ts`, `scripts/optimize-brand-images.sh` | `brand-assets.test.ts` |

`scripts/check-build-artifacts.mjs` also enforces per-route first-load ceilings in
gzip bytes (`ROUTE_FIRST_LOAD_BUDGETS`) for the landing page, marketplace, the
intelligence map's first visit, the command center and compliance. Each ceiling is
the measured value plus 2 %, so a regression fails `npm run build:check`. The
measurement is the entry chunk, the shell modulepreloads, the shell stylesheets,
the route's own chunks and their transitive static import chain — the measurement
the 2026-10-17 frontend audit uses in section 11. `node scripts/check-build-artifacts.mjs
--report --root dist` prints the current numbers. A commit that lowers a route's
first load lowers its ceiling with it.

`vite.config.ts` also injects preconnect tags for the build-time API origin
(from `VITE_API_URL`, with a `dns-prefetch` fallback) and for
`https://api.mapbox.com`; `src/build/preconnect.ts` holds the pure tag builders
and `src/tests/api-preconnect.test.ts` covers them. Only these tags are added
to the shell and to every prerendered page.

The shell self-hosts its webfonts. `src/index.css` declares the sixteen faces
the site uses (JetBrains Mono 400/600, Lato 300/400/700, Montserrat 500/600/700,
each in Google's `latin` and `latin-ext` slice) as `@font-face` rules with
Google's own `unicode-range` and `font-display: swap`, pointing at
`src/assets/fonts/*.woff2`; `scripts/fetch-self-hosted-fonts.sh` re-downloads
those ten files and checks their digests, so a re-run cannot silently swap the
shipped glyphs. `latin-ext` carries the letters port and company names use
(Gdańsk, İstanbul, Constanța, Świnoujście); its five files are not preloaded,
because `unicode-range` makes the browser fetch one only when a page shows such
a letter. The shell no longer requests anything from `fonts.googleapis.com`: the
two preconnects and the stylesheet link are gone. The one Google Fonts request
left in the app is `PartnerShowcasePage.tsx`'s `@import` of DM Serif Display for
its own headings; that predates this step and is not self-hosted yet. `src/build/fontPreload.ts`
builds the two preload tags for the above-the-fold files (Lato 400 and
Montserrat's variable file) from the names Vite emitted, because the hashes only
exist after the CSS is transformed, and places them directly after the shell's
`<meta charset>` (and ahead of the stylesheets), so the charset stays the first
element of `<head>`; `src/tests/self-hosted-fonts.test.ts` covers the face set,
the slice ranges, the files on disk and the preload builder.

All three families are under the SIL Open Font License 1.1. Their licence texts
sit beside the binaries as `src/assets/fonts/OFL-Lato.txt`,
`OFL-Montserrat.txt` and `OFL-JetBrainsMono.txt`, taken unmodified from
`google/fonts` (`ofl/lato`, `ofl/montserrat`, `ofl/jetbrainsmono`). Nothing
imports them, so they are part of the repository's licence record and not of the
build output.

Brand artwork is served right-sized. `scripts/optimize-brand-images.sh` writes
lossless 1x/2x WebP cuts into `src/assets/brand/`, `src/utils/brandImages.ts`
imports them and exports the `srcSet` ladders and the `sizes` hints that go with
them, and every `<img>` keeps its `public/*.png` counterpart as the `src`
fallback and as the public URL other readers use (the social card, the favicon,
the structured-data logo and the masters the generator starts from). Vite
inlines neither the fonts nor the brand images (`build.assetsInlineLimit` opts
`.woff2` and `.webp` out of the default 4 KiB threshold, and leaves every other
asset on it), so the images stay separate hashed files under `/assets/`;
`src/tests/brand-assets.test.ts` guards the
pixel sizes, the descriptor-to-file match and the fallbacks.

Vite 7 keeps the Vite 6 browser target explicitly (`es2020`, Edge 88,
Firefox 78, Chrome 87, Safari 14), rather than adopting the newer Baseline
2025 default. The three build plugins, manual chunk groups and asset inlining
policy are unchanged. `package.json` requires Node `24.x` (also the Vercel
build override); CI, the release workflow and the Docker builder use Node 24.

## Run commands

```bash
npm ci --legacy-peer-deps   # Node 24
npm test && npm run typecheck && npm run i18n:check
npm run build:staging && npm run build:check:staging
npm run build:prod && npm run build:check
```

See [README.md](README.md) for the full routine CI sequence and the separation between local checks and live smoke. [`scripts/deploy.sh`](scripts/deploy.sh) is the staging build guide; the host atomic publisher remains the release control.

## Phase 0 public and release convergence

`publicPageLoaders.ts` is shared by route lazy loading, initial-page preparation
and `prerender/renderPublicRoute.tsx`. Vite emits localized public HTML. The browser
preloads the matching page and translations before React mounts; this preserves
the production approach (createRoot replacement, not React hydrateRoot).
English loads only its own copy. Chinese loads its own copy and the English
fallback. A language switch waits for requested namespaces before publishing
the new language. The public shell loads Lenis only after mount and only when
reduced motion is off.
Production public wording and the producer dataset notice are retained. Authenticated
compliance components keep staging's null/unpriced monetary contract.

`release-vercel.yml` takes an approved full source SHA equal to canonical staging
and an approved backend SHA. `release-vercel.sh` builds one immutable production
candidate, checks exact backend readiness before canary and promotion, captures the
previous deployment, and retains dependency-aware rollback. Candidate-only is the
default. Staging requires its own environment build. See
`docs/vercel-production-release.md`; no release is authorized by local tests.

Phase 0 checks: `src/tests/phase0-*.test.*`,
`node --test scripts/phase0-request-manifest.test.mjs`,
`python3 -m pytest scripts/test_phase0_release.py -q`, and the local-only public
browser smoke `scripts/test_phase0_browser.py`. The request manifest covers both
pinned trees and current source, with explicit retired and stale-wrapper dispositions.
`scripts/phase0_gate.py` owns the disposable pinned PostGIS container, migrations,
synthetic fixtures (`phase0_gate_seed.py`), backend process and two actual browser
bundles (`phase0_gate_browser.py`). Backend egress is restricted to its database;
browser API requests are forwarded to loopback, with other external traffic blocked.
No backend worktree files are changed. Temporary archived trees stay under `work/`,
which TypeScript excludes. `phase0_gate_extra_seed.py` adds nullable historical RFQs
and account-state fixtures. `phase0_gate_m3.py` exercises actual profile/trade/KYC
screens and client boundaries; `phase0_gate_fault_server.py` wraps the unchanged
backend with loopback-only synthetic vault availability controls. A proxy response
is changed to 504 only after the real upload commits, then retained rows are checked.
The PM accepted only the old ETS display exception; see `docs/phase0/progress-task8.md`
for current results and any other failed old-bundle checks.

## Refactor journey net (2026-10-17)

`npm run smoke:journeys` is the safety net every refactor step must pass (the
2026-10-17 refactor design, D10). One command builds the production bundle,
starts a disposable PostgreSQL and the pinned backend release
`56d7577085af99411a6f9c3e34e64ad929d09954` on ephemeral loopback ports with
egress guarded to its database, seeds synthetic fixtures only, and drives the
bundle in a real Chromium from the official Playwright image. Run it on the
test host (`verdaxis-prod-test`); nothing here runs on a developer Mac.

Eleven journeys: login success and wrong password; marketplace browse,
product/port filter, pagination, order book tab, my-orders tab and a
deep-linked slice `/app/m/b30/singapore/spot`; placing a BID and an ASK;
take -> confirm -> deliver -> pay across buyer and supplier sessions;
notifications list and mark read; the intelligence map with ports and the ECA
overlay; the public landing and one public content page. Mapbox styles, tiles
and glyphs are stubbed, so no run needs a token or the public network.

The same-look gate captures nine screens at 1440x1000 (landing, how-it-works,
marketplace light/dark, order book, trade blotter, map light/dark with tiles
stubbed to a solid colour, the admin Users tab) with animations disabled, the
wall clock frozen, the theme pinned and the cookie banner pre-dismissed. The
screens run before the journeys so they capture exactly the seeded state.
`--screenshots compare` (the default) fails above a 0.002 pixel-difference
ratio; `npm run smoke:journeys:record` refreshes the committed baselines in
`scripts/journeys/baselines/`.

The harness stubs the webfonts as well as Mapbox. The committed baselines were
captured with no webfont loaded, so `browser_harness.py` answers an empty
`font/woff2` body for `fonts.googleapis.com` and `fonts.gstatic.com` and for
same-origin `/assets/*.woff2`, the paths the self-hosted fonts are served from.
Without the same-origin rule the fonts would load, text metrics would change and
every screenshot would fail; with it a font never decodes and each page keeps
the fallback the baseline recorded. Add a new webfont origin here when one
appears, and never re-record the baselines to absorb a font change.

The order journeys drive the real order modal. The catalog boundary converts the
wire decimal string into a number (`parseWireDecimal`), so `min_lot_size` is
usable and the review button enables; the take journey reads the prefilled
quantity the same way instead of typing it. Both defects the net first recorded
(the review button never enabling, and the blank take prefill) came from the
decimal-string boundary the audit documents (4.7) and are fixed there.
