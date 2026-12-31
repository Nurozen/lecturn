import type { ManagedEndpointDeprovisionTarget } from "../environments/ManagedEndpointProvider.ts";
import type { PersonalPaidFacts } from "../billing/BillingStore.ts";
import { sql } from "drizzle-orm";
import type {
  RelayAgentActivityAggregateState,
  RelayAgentActivityState,
  RelayAgentAwarenessPreferences,
  RelayManagedEndpointOrigin,
} from "@lecturn/contracts/relay";
import {
  bigint,
  check,
  boolean,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  uniqueIndex,
  varchar,
} from "drizzle-orm/pg-core";

// Identity of one push-notification event: a thread in a given phase + status.
// Deliberately timestamp-free so heartbeat republishes map to the same event.
export interface NotifiedPushEvent {
  readonly environmentId: string;
  readonly threadId: string;
  readonly phase: string;
  readonly status: string;
  // The ring is still owed: a Live Activity update showed this event silently
  // because the user was present at a client, which consumed the transition a
  // later alert would have keyed on. Absent on events that already rang.
  readonly deferred?: true;
}

export const relayMobileDevices = pgTable(
  "relay_mobile_devices",
  {
    userId: varchar("user_id", { length: 255 }).notNull(),
    deviceId: varchar("device_id", { length: 255 }).notNull(),
    label: text("label").notNull().default("iOS device"),
    accountLabel: text("account_label"),
    accountColor: varchar("account_color", { length: 7 }),
    platform: varchar("platform", { length: 16 }).notNull().$type<"ios" | "android">(),
    iosMajorVersion: integer("ios_major_version"),
    androidApiLevel: integer("android_api_level"),
    appVersion: varchar("app_version", { length: 64 }),
    bundleId: varchar("bundle_id", { length: 255 }),
    apsEnvironment: varchar("aps_environment", { length: 16 }).$type<"sandbox" | "production">(),
    pushToken: text("push_token"),
    pushToStartToken: text("push_to_start_token"),
    preferencesJson: jsonb("preferences_json").notNull().$type<RelayAgentAwarenessPreferences>(),
    // Push-notification events already rung on this device, so republishes of
    // an unchanged state stay silent, plus Live Activity rings deferred while
    // the user was present. Null until the first entry is written.
    notifiedPushEventsJson: jsonb("notified_push_events_json").$type<
      ReadonlyArray<NotifiedPushEvent>
    >(),
    createdAt: varchar("created_at", { length: 64 }).notNull(),
    updatedAt: varchar("updated_at", { length: 64 }).notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.userId, table.deviceId] }),
    uniqueIndex("idx_relay_mobile_devices_push_token").on(table.userId, table.pushToken),
    uniqueIndex("idx_relay_mobile_devices_push_to_start_token").on(
      table.userId,
      table.pushToStartToken,
    ),
  ],
);

export const relayLiveActivities = pgTable(
  "relay_live_activities",
  {
    userId: varchar("user_id", { length: 255 }).notNull(),
    deviceId: varchar("device_id", { length: 255 }).notNull(),
    activityPushToken: text("activity_push_token"),
    remoteStartQueuedAt: varchar("remote_start_queued_at", { length: 64 }),
    remoteStartedAt: varchar("remote_started_at", { length: 64 }),
    endedAt: varchar("ended_at", { length: 64 }),
    lastAggregateJson: jsonb("last_aggregate_json").$type<RelayAgentActivityAggregateState>(),
    lastLiveActivityDeliveryAt: varchar("last_live_activity_delivery_at", { length: 64 }),
    createdAt: varchar("created_at", { length: 64 }).notNull(),
    updatedAt: varchar("updated_at", { length: 64 }).notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.userId, table.deviceId] }),
    uniqueIndex("idx_relay_live_activities_activity_push_token").on(
      table.userId,
      table.activityPushToken,
    ),
  ],
);

export const relayEnvironmentLinks = pgTable(
  "relay_environment_links",
  {
    userId: varchar("user_id", { length: 191 }).notNull(),
    environmentId: varchar("environment_id", { length: 191 }).notNull(),
    environmentLabel: text("environment_label").notNull().default("Lecturn Environment"),
    environmentPublicKey: text("environment_public_key").notNull(),
    endpointHttpBaseUrl: text("endpoint_http_base_url").notNull(),
    endpointWsBaseUrl: text("endpoint_ws_base_url").notNull(),
    endpointProviderKind: varchar("endpoint_provider_kind", { length: 32 }).notNull(),
    notificationsEnabled: boolean("notifications_enabled").notNull().default(true),
    liveActivitiesEnabled: boolean("live_activities_enabled").notNull().default(true),
    managedTunnelsEnabled: boolean("managed_tunnels_enabled").notNull().default(false),
    holdWebhooksWhileOffline: boolean("hold_webhooks_while_offline").notNull().default(false),
    createdByDeviceId: varchar("created_by_device_id", { length: 191 }),
    revokedAt: varchar("revoked_at", { length: 64 }),
    createdAt: varchar("created_at", { length: 64 }).notNull(),
    updatedAt: varchar("updated_at", { length: 64 }).notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.userId, table.environmentId] }),
    index("idx_relay_environment_links_environment").on(table.environmentId, table.revokedAt),
  ],
);

export const relayManagedEndpointAllocations = pgTable(
  "relay_managed_endpoint_allocations",
  {
    userId: varchar("user_id", { length: 191 }).notNull(),
    environmentId: varchar("environment_id", { length: 191 }).notNull(),
    hostname: text("hostname").notNull(),
    tunnelId: varchar("tunnel_id", { length: 191 }),
    tunnelName: text("tunnel_name").notNull(),
    dnsRecordId: varchar("dns_record_id", { length: 191 }),
    readyAt: varchar("ready_at", { length: 64 }),
    recoveryEnabledAt: varchar("recovery_enabled_at", { length: 64 }),
    recoveryEnvironmentPublicKey: text("recovery_environment_public_key"),
    tunnelReleasedAt: varchar("tunnel_released_at", { length: 64 }),
    origin: jsonb("origin").$type<RelayManagedEndpointOrigin>(),
    generation: integer("generation").notNull().default(0),
    createdAt: varchar("created_at", { length: 64 }).notNull(),
    updatedAt: varchar("updated_at", { length: 64 }).notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.userId, table.environmentId] }),
    uniqueIndex("idx_relay_managed_endpoint_allocations_hostname").on(table.hostname),
    uniqueIndex("idx_relay_managed_endpoint_allocations_tunnel_name").on(table.tunnelName),
  ],
);

// One row per upstream API whose rate limit is shared by every Worker
// isolate, so a 429 seen by one isolate pauses the rest.
export const relayUpstreamApiPauses = pgTable("relay_upstream_api_pauses", {
  api: varchar("api", { length: 64 }).primaryKey(),
  pausedUntilMs: bigint("paused_until_ms", { mode: "number" }).notNull(),
});

export const relayManagedTunnelLimits = pgTable("relay_managed_tunnel_limits", {
  userId: varchar("user_id", { length: 191 }).primaryKey(),
  maxTunnels: integer("max_tunnels").notNull(),
  createdAt: varchar("created_at", { length: 64 }).notNull(),
  updatedAt: varchar("updated_at", { length: 64 }).notNull(),
});

export const relayEnvironmentCredentials = pgTable(
  "relay_environment_credentials",
  {
    credentialId: varchar("credential_id", { length: 64 }).primaryKey(),
    environmentId: varchar("environment_id", { length: 191 }).notNull(),
    environmentPublicKey: text("environment_public_key").notNull(),
    credentialHash: varchar("credential_hash", { length: 191 }).notNull(),
    revokedAt: varchar("revoked_at", { length: 64 }),
    createdAt: varchar("created_at", { length: 64 }).notNull(),
    updatedAt: varchar("updated_at", { length: 64 }).notNull(),
  },
  (table) => [
    uniqueIndex("idx_relay_environment_credentials_hash").on(table.credentialHash),
    index("idx_relay_environment_credentials_environment_key").on(
      table.environmentId,
      table.environmentPublicKey,
      table.revokedAt,
    ),
  ],
);

export const relayAgentActivityRows = pgTable(
  "relay_agent_activity_rows",
  {
    environmentId: varchar("environment_id", { length: 191 }).notNull(),
    environmentPublicKey: text("environment_public_key").notNull(),
    threadId: varchar("thread_id", { length: 512 }).notNull(),
    stateJson: jsonb("state_json").notNull().$type<RelayAgentActivityState>(),
    updatedAt: varchar("updated_at", { length: 64 }).notNull(),
    createdAt: varchar("created_at", { length: 64 }).notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.environmentId, table.environmentPublicKey, table.threadId] }),
  ],
);

export const relayDeliveryAttempts = pgTable(
  "relay_delivery_attempts",
  {
    id: varchar("id", { length: 36 }).primaryKey(),
    createdAt: varchar("created_at", { length: 64 }).notNull(),
    userId: varchar("user_id", { length: 255 }),
    environmentId: varchar("environment_id", { length: 191 }),
    threadId: varchar("thread_id", { length: 512 }),
    deviceId: varchar("device_id", { length: 255 }),
    kind: varchar("kind", { length: 64 }).notNull(),
    sourceJobId: varchar("source_job_id", { length: 64 }),
    tokenSuffix: varchar("token_suffix", { length: 16 }),
    apnsStatus: integer("apns_status"),
    apnsReason: text("apns_reason"),
    apnsId: varchar("apns_id", { length: 128 }),
    transportError: text("transport_error"),
  },
  (table) => [
    index("idx_relay_delivery_attempts_created").on(table.createdAt),
    uniqueIndex("idx_relay_delivery_attempts_source_job").on(table.sourceJobId),
  ],
);

export const relayDpopProofs = pgTable(
  "relay_dpop_proofs",
  {
    thumbprint: varchar("thumbprint", { length: 128 }).notNull(),
    jti: varchar("jti", { length: 255 }).notNull(),
    iat: integer("iat").notNull(),
    expiresAt: varchar("expires_at", { length: 64 }).notNull(),
    createdAt: varchar("created_at", { length: 64 }).notNull(),
  },
  (table) => [
    // No index on expires_at: pruning a few minutes of proofs is cheaper as a scan than
    // maintaining a second index on every request's insert.
    primaryKey({ columns: [table.thumbprint, table.jti] }),
  ],
);

// Clerk account deletions: pending until a pass succeeds after every relay token issued before
// the request has expired, then kept as the record of what was deleted and when. Re-run after a
// backup restore by clearing completed_at.
export const relayAccountDeletions = pgTable(
  "relay_account_deletions",
  {
    userId: varchar("user_id", { length: 255 }).primaryKey(),
    requestedAt: varchar("requested_at", { length: 64 }).notNull(),
    attempts: integer("attempts").notNull().default(0),
    completedAt: varchar("completed_at", { length: 64 }),
  },
  (table) => [
    index("idx_relay_account_deletions_pending")
      .on(table.attempts, table.requestedAt)
      .where(sql`${table.completedAt} is null`),
  ],
);

/** Minimal durable billing state. Provider operations are fenced by a short account lease. */
export const relayBillingAccounts = pgTable("relay_billing_accounts", {
  userId: varchar("user_id", { length: 255 }).primaryKey(),
  customerId: varchar("customer_id", { length: 255 }).unique(),
  deletedAt: bigint("deleted_at", { mode: "number" }),
  generation: integer("generation").notNull().default(0),
  leaseToken: varchar("lease_token", { length: 64 }),
  leaseUntil: bigint("lease_until", { mode: "number" }).notNull().default(0),
  reconcileAfter: bigint("reconcile_after", { mode: "number" }).notNull().default(0),
  state: jsonb("state").notNull().default({}),
  paidFacts: jsonb("paid_facts").$type<PersonalPaidFacts>(),
  decisionsAccountLabel: text("decisions_account_label"),
  updatedAt: bigint("updated_at", { mode: "number" }).notNull(),
});

export const relayBillingInbox = pgTable(
  "relay_billing_inbox",
  {
    id: varchar("id", { length: 255 }).primaryKey(),
    customerId: varchar("customer_id", { length: 255 }),
    userId: varchar("user_id", { length: 255 }),
    kind: varchar("kind", { length: 255 }).notNull(),
    objectId: text("object_id"),
    createdAt: bigint("created_at", { mode: "number" }).notNull(),
    processedAt: bigint("processed_at", { mode: "number" }),
    attempts: integer("attempts").notNull().default(0),
    nextAttemptAt: bigint("next_attempt_at", { mode: "number" }).notNull().default(0),
  },
  (table) => [index("relay_billing_inbox_pending").on(table.processedAt, table.createdAt)],
);

/** Enabled pending and offline environments consume capacity until explicitly disabled. */
export const relayManagedReservations = pgTable(
  "relay_managed_reservations",
  {
    userId: varchar("user_id", { length: 255 }).notNull(),
    environmentId: varchar("environment_id", { length: 191 }).notNull(),
    generation: integer("generation").notNull(),
    accountGeneration: integer("account_generation").notNull(),
    fundingOrganizationId: text("funding_organization_id"),
    enabled: boolean("enabled").notNull(),
    state: varchar("state", { length: 16 }).notNull().$type<"pending" | "active" | "disabled">(),
    updatedAt: bigint("updated_at", { mode: "number" }).notNull(),
  },
  (table) => [primaryKey({ columns: [table.userId, table.environmentId] })],
);

export const relayManagedSuspensions = pgTable(
  "relay_managed_suspensions",
  {
    tunnelId: text("tunnel_id").primaryKey(),
    userId: text("user_id").notNull(),
    environmentId: text("environment_id").notNull(),
    accountGeneration: integer("account_generation").notNull(),
    reservationGeneration: integer("reservation_generation"),
    stage: text("stage").notNull().default("pending"),
    attempts: integer("attempts").notNull().default(0),
    retryAt: bigint("retry_at", { mode: "number" }).notNull().default(0),
    createdAt: bigint("created_at", { mode: "number" }).notNull(),
    completedAt: bigint("completed_at", { mode: "number" }),
    lastError: text("last_error"),
  },
  (table) => [
    index("idx_relay_managed_suspensions_pending")
      .on(table.userId, table.environmentId)
      .where(sql`${table.completedAt} IS NULL`),
    index("idx_relay_managed_suspensions_retry")
      .on(table.retryAt)
      .where(sql`${table.completedAt} IS NULL`),
  ],
);

export const relayBillingEnforcementControl = pgTable(
  "relay_billing_enforcement_control",
  {
    id: integer("id").primaryKey(),
    enabled: boolean("enabled").notNull().default(false),
    epoch: integer("epoch").notNull().default(0),
  },
  (table) => [check("relay_billing_enforcement_control_singleton", sql`${table.id}=1`)],
);

export const relayBillingIdentityChecks = pgTable("relay_billing_identity_checks", {
  userId: text("user_id")
    .primaryKey()
    .references(() => relayBillingAccounts.userId),
  nextCheckAt: bigint("next_check_at", { mode: "number" }).notNull().default(0),
  checkedAt: bigint("checked_at", { mode: "number" }),
  outcome: text("outcome"),
});

export const relayBillingOperatorAudit = pgTable("relay_billing_operator_audit", {
  id: bigint("id", { mode: "number" }).primaryKey().generatedAlwaysAsIdentity(),
  operation: text("operation").notNull(),
  target: text("target"),
  reason: text("reason").notNull(),
  createdAt: bigint("created_at", { mode: "number" }).notNull(),
});

export const relayBillingGrantAudit = pgTable(
  "relay_billing_grant_audit",
  {
    id: text("id").primaryKey(),
    userId: text("user_id").notNull(),
    operator: text("operator").notNull(),
    action: text("action").notNull(),
    reason: text("reason").notNull(),
    grantId: text("grant_id"),
    startsAt: bigint("starts_at", { mode: "number" }),
    endsAt: bigint("ends_at", { mode: "number" }),
    environmentLimit: integer("environment_limit"),
    createdAt: bigint("created_at", { mode: "number" }).notNull(),
  },
  (table) => [
    check("relay_billing_grant_audit_action", sql`${table.action} IN ('grant','revoke')`),
  ],
);

export const relayBillingPaymentReviews = pgTable("relay_billing_payment_reviews", {
  invoiceId: text("invoice_id").primaryKey(),
  userId: text("user_id").notNull(),
  customerId: text("customer_id").notNull(),
  subscriptionId: text("subscription_id").notNull(),
  amountPaid: bigint("amount_paid", { mode: "number" }).notNull(),
  currency: text("currency").notNull(),
  paidAt: bigint("paid_at", { mode: "number" }).notNull(),
  deletedAt: bigint("deleted_at", { mode: "number" }).notNull(),
  reason: text("reason").notNull(),
  status: text("status").notNull().default("pending"),
  detectedAt: bigint("detected_at", { mode: "number" }).notNull(),
  resolvedAt: bigint("resolved_at", { mode: "number" }),
  resolution: text("resolution"),
  operator: text("operator"),
});

export const relayManagedGatewayAccounts = pgTable(
  "relay_managed_gateway_accounts",
  {
    userId: text("user_id").primaryKey(),
    generation: bigint("generation", { mode: "number" }).notNull().default(0),
    nextSyncAt: bigint("next_sync_at", { mode: "number" }).notNull().default(0),
  },
  (table) => [index("idx_relay_managed_gateway_accounts_due").on(table.nextSyncAt, table.userId)],
);

export const relayManagedGatewayEnvironments = pgTable(
  "relay_managed_gateway_environments",
  {
    userId: text("user_id")
      .notNull()
      .references(() => relayManagedGatewayAccounts.userId),
    environmentId: text("environment_id").notNull(),
    publicHostname: text("public_hostname").notNull(),
    originHostname: text("origin_hostname").notNull(),
    originDnsRecordId: text("origin_dns_record_id"),
    generation: bigint("generation", { mode: "number" }).notNull(),
    ready: boolean("ready").notNull().default(false),
    deleting: boolean("deleting").notNull().default(false),
  },
  (table) => [
    primaryKey({ columns: [table.userId, table.environmentId] }),
    uniqueIndex("idx_relay_managed_gateway_public_hostname").on(table.publicHostname),
    uniqueIndex("idx_relay_managed_gateway_origin_hostname").on(table.originHostname),
  ],
);

export const relayTeamAccounts = pgTable(
  "relay_team_accounts",
  {
    organizationId: text("organization_id").primaryKey(),
    ownerUserId: text("owner_user_id").notNull(),
    customerId: text("customer_id").unique(),
    subscriptionId: text("subscription_id").unique(),
    purchasedSeats: integer("purchased_seats").notNull().default(0),
    accessUntil: bigint("access_until", { mode: "number" }),
    accessWindowStart: bigint("access_window_start", { mode: "number" }),
    interval: text("interval"),
    currentPeriodEnd: bigint("current_period_end", { mode: "number" }),
    pendingSeats: integer("pending_seats"),
    policy: jsonb("policy")
      .notNull()
      .default({ allowedProviders: null, publishAgentActivity: true }),
    generation: integer("generation").notNull().default(0),
    billingState: jsonb("billing_state").notNull().default({}),
    status: text("status").notNull().default("free"),
    suspended: boolean("suspended").notNull().default(false),
    reconcileAfter: bigint("reconcile_after", { mode: "number" }).notNull().default(0),
    billingLeaseOwner: text("billing_lease_owner"),
    billingLeaseExpiresAt: bigint("billing_lease_expires_at", { mode: "number" })
      .notNull()
      .default(0),
    createdAt: bigint("created_at", { mode: "number" }).notNull(),
    updatedAt: bigint("updated_at", { mode: "number" }).notNull(),
  },
  (table) => [
    check("relay_team_accounts_purchased_seats_check", sql`${table.purchasedSeats} >= 0`),
    check("relay_team_accounts_pending_seats_check", sql`${table.pendingSeats} >= 0`),
    check("relay_team_accounts_interval_check", sql`${table.interval} IN ('month','year')`),
  ],
);
export const relayTeamSeats = pgTable(
  "relay_team_seats",
  {
    organizationId: text("organization_id")
      .notNull()
      .references(() => relayTeamAccounts.organizationId),
    userId: text("user_id").notNull(),
    assignedAt: bigint("assigned_at", { mode: "number" }).notNull(),
  },
  (table) => [primaryKey({ columns: [table.organizationId, table.userId] })],
);
export const relayTeamEnvironmentFunding = pgTable(
  "relay_team_environment_funding",
  {
    userId: text("user_id").notNull(),
    environmentId: text("environment_id").notNull(),
    organizationId: text("organization_id")
      .notNull()
      .references(() => relayTeamAccounts.organizationId),
    createdAt: bigint("created_at", { mode: "number" }).notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.userId, table.environmentId] }),
    index("relay_team_funding_org").on(table.organizationId, table.userId),
  ],
);
export const relayTeamAudit = pgTable(
  "relay_team_audit",
  {
    id: text("id").primaryKey(),
    organizationId: text("organization_id")
      .notNull()
      .references(() => relayTeamAccounts.organizationId),
    actorUserId: text("actor_user_id").notNull(),
    action: text("action").notNull(),
    subjectId: text("subject_id"),
    createdAt: bigint("created_at", { mode: "number" }).notNull(),
  },
  (table) => [index("relay_team_audit_org").on(table.organizationId, table.createdAt)],
);

export const relayTeamDeletedUsers = pgTable("relay_team_deleted_users", {
  userId: text("user_id").primaryKey(),
  deletedAt: bigint("deleted_at", { mode: "number" }).notNull(),
});

/** Serializes token claims across users, including concurrent first registration. */
export const relayPushTokenOwners = pgTable(
  "relay_push_token_owners",
  {
    kind: text("kind").notNull(),
    token: text("token").notNull(),
    deviceId: varchar("device_id", { length: 255 }).notNull(),
  },
  (table) => [primaryKey({ columns: [table.kind, table.token] })],
);

export const relayEnvironmentLinkOwners = pgTable("relay_environment_link_owners", {
  legacyCleanupPending: boolean("legacy_cleanup_pending").notNull().default(false),
  environmentId: varchar("environment_id", { length: 191 }).primaryKey(),
});
export const relayEnvironmentLinkCleanup = pgTable(
  "relay_environment_link_cleanup",
  {
    userId: varchar("user_id", { length: 191 }).notNull(),
    environmentId: varchar("environment_id", { length: 191 }).notNull(),
    target: jsonb("target").$type<ManagedEndpointDeprovisionTarget | null>(),
    organizationId: text("organization_id"),
  },
  (table) => [primaryKey({ columns: [table.userId, table.environmentId] })],
);

/** Decisions funding is separate from account links and Connect grants. */
export const relayDecisionFunding = pgTable(
  "relay_decision_funding",
  {
    featureId: text("feature_id").notNull().default("decisions"),
    environmentId: text("environment_id").primaryKey(),
    publicKey: text("public_key").notNull(),
    generation: integer("generation").notNull().default(0),
    payerId: text("payer_id"),
    state: text("state").notNull().default("unfunded"),
  },
  (table) => [
    check(
      "relay_decision_funding_feature_id_check",
      sql`${table.featureId} IN ('decisions','contextual','squires')`,
    ),
    index("relay_decision_funding_payer").on(table.payerId),
    check("relay_decision_funding_state", sql`${table.state} IN ('unfunded','active','revoked')`),
    check("relay_decision_funding_generation", sql`${table.generation} >= 0`),
  ],
);
export const relayDecisionFundingChallenges = pgTable(
  "relay_decision_funding_challenges",
  {
    featureId: text("feature_id").notNull().default("decisions"),
    id: text("id").primaryKey(),
    environmentId: text("environment_id")
      .notNull()
      .references(() => relayDecisionFunding.environmentId),
    publicKey: text("public_key").notNull(),
    generation: integer("generation").notNull(),
    expiresAt: bigint("expires_at", { mode: "number" }).notNull(),
    payerId: text("payer_id"),
    redeemedGeneration: integer("redeemed_generation"),
    canceled: boolean("canceled").notNull().default(false),
    revoked: boolean("revoked").notNull().default(false),
  },
  (table) => [
    check(
      "relay_decision_funding_challenges_feature_id_check",
      sql`${table.featureId} IN ('decisions','contextual','squires')`,
    ),
    index("relay_decision_challenges_environment").on(table.environmentId),
  ],
);
export const relayDecisionGrants = pgTable(
  "relay_decision_grants",
  {
    id: text("id").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => relayBillingAccounts.userId),
    startsAt: bigint("starts_at", { mode: "number" }).notNull(),
    endsAt: bigint("ends_at", { mode: "number" }).notNull(),
    monthlyInputTokens: bigint("monthly_input_tokens", { mode: "number" }).notNull(),
    operator: text("operator").notNull(),
    reason: text("reason").notNull(),
    revokedAt: bigint("revoked_at", { mode: "number" }),
  },
  (table) => [
    index("relay_decision_grants_user").on(table.userId),
    check(
      "relay_decision_grants_window",
      sql`${table.startsAt} > 0 AND ${table.endsAt} > ${table.startsAt}`,
    ),
    check(
      "relay_decision_grants_allowance",
      sql`${table.monthlyInputTokens} > 0 AND ${table.monthlyInputTokens} <= 9007199254740991`,
    ),
  ],
);

/** Content-free, durable metering. Request identities remain tombstones after result expiry. */
export const relayDecisionUsageAccounts = pgTable(
  "relay_decision_usage_accounts",
  {
    payerId: text("payer_id").primaryKey(),
    exposureNano: bigint("exposure_nano", { mode: "number" }).notNull().default(0),
  },
  (table) => [check("decision_usage_account_exposure", sql`${table.exposureNano} >= 0`)],
);
export const relayDecisionUsageWindows = pgTable(
  "relay_decision_usage_windows",
  {
    limitInputTokens: bigint("limit_input_tokens", { mode: "number" }),
    poolBasis: text("pool_basis"),
    payerId: text("payer_id").notNull(),
    windowStart: bigint("window_start", { mode: "number" }).notNull(),
    windowEnd: bigint("window_end", { mode: "number" }).notNull(),
    usedInputTokens: bigint("used_input_tokens", { mode: "number" }).notNull().default(0),
    reservedInputTokens: bigint("reserved_input_tokens", { mode: "number" }).notNull().default(0),
  },
  (table) => [
    check(
      "relay_decision_usage_windows_pool_basis_check",
      sql`${table.poolBasis} IN ('subscription','grant')`,
    ),
    primaryKey({ columns: [table.payerId, table.windowStart] }),
    check(
      "decision_usage_window_counts",
      sql`${table.usedInputTokens} >= 0 AND ${table.reservedInputTokens} >= 0`,
    ),
  ],
);
export const relayDecisionUsageRuns = pgTable(
  "relay_decision_usage_runs",
  {
    featureId: text("feature_id").notNull().default("decisions"),
    payerId: text("payer_id").notNull(),
    runId: text("run_id").notNull(),
    attemptCount: integer("attempt_count").notNull().default(0),
    spentNano: bigint("spent_nano", { mode: "number" }).notNull().default(0),
  },
  (table) => [
    check(
      "relay_decision_usage_runs_feature_id_check",
      sql`${table.featureId} IN ('decisions','contextual','squires')`,
    ),
    primaryKey({ columns: [table.payerId, table.runId] }),
    check("decision_usage_run_counts", sql`${table.attemptCount} >= 0 AND ${table.spentNano} >= 0`),
  ],
);
export const relayDecisionUsageRequests = pgTable(
  "relay_decision_usage_requests",
  {
    legacyFingerprint: text("legacy_fingerprint"),
    backend: text("backend").notNull().default("legacy"),
    featureId: text("feature_id").notNull().default("decisions"),
    payerId: text("payer_id").notNull(),
    requestId: text("request_id").notNull(),
    environmentId: text("environment_id").notNull(),
    publicKey: text("public_key").notNull(),
    credentialId: text("credential_id").notNull(),
    fundingGeneration: integer("funding_generation").notNull(),
    runId: text("run_id").notNull(),
    fingerprint: text("fingerprint").notNull(),
    model: text("model").notNull(),
    templateVersion: text("template_version").notNull(),
    windowStart: bigint("window_start", { mode: "number" }).notNull(),
    windowEnd: bigint("window_end", { mode: "number" }).notNull(),
    holdTokens: bigint("hold_tokens", { mode: "number" }).notNull().default(0),
    debitedInputTokens: bigint("debited_input_tokens", { mode: "number" }).notNull().default(0),
    status: text("status").notNull().default("pending"),
    attemptCount: integer("attempt_count").notNull().default(0),
    activeAttemptId: text("active_attempt_id"),
    resultJson: jsonb("result_json"),
    qualificationId: text("qualification_id"),
    resultExpiresAt: bigint("result_expires_at", { mode: "number" }),
    createdAt: bigint("created_at", { mode: "number" }).notNull(),
  },
  (table) => [
    check(
      "relay_decision_usage_requests_feature_id_check",
      sql`${table.featureId} IN ('decisions','contextual','squires')`,
    ),
    check(
      "decision_usage_qualification",
      sql`${table.qualificationId} IS NULL OR (${table.templateVersion}='decisions-equivalence-v1' AND ${table.backend}='private-evaluator' AND length(${table.qualificationId}) BETWEEN 1 AND 256 AND btrim(${table.qualificationId})=${table.qualificationId})`,
    ),
    primaryKey({ columns: [table.payerId, table.requestId] }),
    check(
      "decision_usage_request_status",
      sql`${table.status} IN ('pending','unknown','succeeded','failed','expired')`,
    ),
    check(
      "decision_usage_request_counts",
      sql`${table.holdTokens} >= 0 AND ${table.debitedInputTokens} >= 0 AND ${table.attemptCount} >= 0`,
    ),
  ],
);
export const relayDecisionUsageAttempts = pgTable(
  "relay_decision_usage_attempts",
  {
    nextCheckAt: bigint("next_check_at", { mode: "number" }).notNull().default(0),
    policyVersion: text("policy_version").notNull().default("decisions-v1"),
    requestFingerprint: text("request_fingerprint").notNull().default(""),
    backend: text("backend").notNull().default("legacy"),
    featureId: text("feature_id").notNull().default("decisions"),
    id: text("id").primaryKey(),
    payerId: text("payer_id").notNull(),
    requestId: text("request_id").notNull(),
    runId: text("run_id").notNull(),
    environmentId: text("environment_id").notNull(),
    windowStart: bigint("window_start", { mode: "number" }).notNull(),
    holdNano: bigint("hold_nano", { mode: "number" }).notNull(),
    priceNano: bigint("price_nano", { mode: "number" }).notNull(),
    status: text("status").notNull(),
    deadline: bigint("deadline", { mode: "number" }).notNull(),
    actualTokens: bigint("actual_tokens", { mode: "number" }),
    costNano: bigint("cost_nano", { mode: "number" }),
    createdAt: bigint("created_at", { mode: "number" }).notNull(),
  },
  (table) => [
    index("relay_extension_attempt_recovery")
      .on(table.featureId, table.backend, table.nextCheckAt, table.id)
      .where(
        sql`${table.costNano} IS NULL AND ${table.status} IN ('dispatched','unknown','expired')`,
      ),
    index("relay_extension_attempt_unresolved")
      .on(table.environmentId, table.createdAt)
      .where(sql`${table.backend}='private-evaluator' AND ${table.costNano} IS NULL`),
    check(
      "relay_decision_usage_attempts_feature_id_check",
      sql`${table.featureId} IN ('decisions','contextual','squires')`,
    ),
    index("decision_usage_attempt_account").on(table.payerId, table.createdAt),
    index("decision_usage_attempt_reconcile").on(table.status, table.deadline),
    index("decision_usage_attempt_environment").on(table.environmentId, table.status),
    check(
      "decision_usage_attempt_status",
      sql`${table.status} IN ('admitted','dispatched','unknown','succeeded','failed','expired','late')`,
    ),
  ],
);
export const relayDecisionUsageControl = pgTable(
  "relay_decision_usage_control",
  {
    id: integer("id").primaryKey(),
    exposureNano: bigint("exposure_nano", { mode: "number" }).notNull().default(0),
    anomaly: boolean("anomaly").notNull().default(false),
  },
  (table) => [
    check("decision_usage_control_id", sql`${table.id}=1`),
    check("decision_usage_control_exposure", sql`${table.exposureNano} >= 0`),
  ],
);

/** Compatibility shape; controlled promotion widens keys only after old workers retire. */
export const relayExtensionsSchema = pgTable(
  "relay_extensions_schema",
  {
    id: integer("id").primaryKey(),
    phase: integer("phase").notNull().default(0),
    minimumReservationEpoch: integer("minimum_reservation_epoch").notNull().default(0),
    compatibilityDeployments: integer("compatibility_deployments").notNull().default(0),
    rollbackFloor: text("rollback_floor"),
  },
  (table) => [
    check("relay_extensions_schema_id_check", sql`${table.id}=1`),
    check("relay_extensions_schema_phase_check", sql`${table.phase} IN (0,1)`),
  ],
);
export const relayExtensionAdmissionGrants = pgTable(
  "relay_extension_admission_grants",
  {
    id: text("id").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => relayBillingAccounts.userId),
    featureId: text("feature_id").notNull(),
    startsAt: bigint("starts_at", { mode: "number" }).notNull(),
    endsAt: bigint("ends_at", { mode: "number" }).notNull(),
    revokedAt: bigint("revoked_at", { mode: "number" }),
    operator: text("operator").notNull(),
    reason: text("reason").notNull(),
  },
  (table) => [
    check(
      "relay_extension_admission_grants_feature_id_check",
      sql`${table.featureId} IN ('decisions','contextual','squires')`,
    ),
    check("relay_extension_admission_grants_check", sql`${table.endsAt} > ${table.startsAt}`),
  ],
);

export const relayExtensionsEvaluatorCleanup = pgTable("relay_extensions_evaluator_cleanup", {
  environmentId: text("environment_id").primaryKey(),
  minimumAdmissibilityEpoch: bigint("minimum_admissibility_epoch", { mode: "number" })
    .notNull()
    .default(0),
  nextCheckAt: bigint("next_check_at", { mode: "number" }).notNull().default(0),
});
