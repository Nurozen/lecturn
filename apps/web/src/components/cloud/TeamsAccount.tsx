import { thrownErrorMessage } from "@lecturn/client-runtime/errors";
import { msg, T, useGT, useMessages } from "gt-react";
import { m } from "~/i18n/messages";
import { providerClients } from "../settings/providerDriverMeta";
import { useAuth } from "@clerk/react";
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { selectTeam, type TeamDetail, type TeamSeatPreview } from "@lecturn/client-runtime/relay";
import { configuredHostedAppUrl, isHostedStaticApp } from "../../hostedPairing";
import { Button } from "../ui/button";
import { hostedBillingUrl } from "../../cloud/accountPicker";
import type { PickedConnectAccount } from "../clerk/ConnectAccountPicker";
import { TeamSelector, useSelectedTeam, useTeamClient } from "./TeamSelector";

const inputClass = "w-full rounded-md border bg-background px-3 py-2 text-sm text-foreground";

const TEAM_ROLE_LABELS: Record<TeamDetail["organization"]["role"], string> = {
  owner: msg("owner", { $context: "team role" }),
  admin: msg("admin", { $context: "team role" }),
  member: msg("member", { $context: "team role" }),
};
const ENVIRONMENT_STATUS_LABELS: Record<TeamDetail["environments"][number]["status"], string> = {
  linked: msg("linked", { $context: "environment status" }),
  unlinked: msg("unlinked", { $context: "environment status" }),
};
/** The relay's own state names; one that is not listed shows as the relay sent it. */
const TEAM_BILLING_STATE_LABELS: Readonly<Record<string, string>> = {
  active: msg("active", { $context: "subscription state" }),
  trialing: msg("trialing", { $context: "subscription state" }),
  canceled: msg("canceled", { $context: "subscription state" }),
};
const AUDIT_LABELS: Readonly<Record<string, string>> = {
  "seat.assigned": msg("Seat assigned"),
  "seat.revoked": msg("Seat revoked"),
  "environment.funded": msg("Environment linked to company"),
  "environment.unfunded": msg("Company environment unlinked"),
  "policy.updated": msg("Managed settings updated"),
  "organization.created": msg("Company created"),
  "member.invited": msg("Member invited"),
  "invitation.revoked": msg("Invitation revoked"),
  "role.admin": msg("Administrator role granted"),
  "role.member": msg("Member role granted"),
  "member.removed": msg("Member removed"),
};
const UNKNOWN_AUDIT_LABEL = msg("Team account updated");

/**
 * `account` is the dialog's chosen account. Without a choice,
 * teams follow Clerk's active account.
 */
export function TeamsAccount({ account }: { readonly account?: PickedConnectAccount }) {
  const gt = useGT();
  const chosen = account?.visible ? account : null;
  // Keyed by a chosen account, so one account's team is never shown under another's name.
  const key = chosen ? (chosen.accountId ?? "signed-out") : undefined;
  if (isHostedStaticApp())
    return (
      <HostedTeamsAccount key={key} accountId={chosen?.accountId} picker={chosen?.picker ?? null} />
    );
  return (
    <section className="space-y-5 p-6">
      <h2 className="text-2xl">
        <T>Lecturn Teams</T>
      </h2>
      {chosen?.picker}
      <TeamSelector key={key} accountId={chosen?.accountId} />
      <p className="text-sm text-muted-foreground">
        <T>
          Choose company access here. Manage your company, members, seats and policies in the hosted
          Lecturn web app.
        </T>
      </p>
      <a
        className="inline-flex rounded-lg border border-primary/30 bg-primary/10 px-4 py-2 text-sm font-medium text-foreground"
        href={hostedBillingUrl({
          hostedAppUrl: configuredHostedAppUrl(),
          tab: "teams",
          accountId: chosen?.accountId,
        })}
        target="_blank"
        rel="noopener noreferrer"
      >
        <T>Manage Teams in browser</T>
      </a>
      <p className="text-sm text-muted-foreground">
        {chosen?.email
          ? gt("Use {email} in your browser.", { email: chosen.email })
          : gt("Use the same Lecturn account in your browser.")}
      </p>
    </section>
  );
}

function HostedTeamsAccount({
  accountId,
  picker,
}: {
  /** undefined follows Clerk's active account. */
  readonly accountId: string | null | undefined;
  readonly picker: ReactNode;
}) {
  const gt = useGT();
  const resolveMessage = useMessages();
  const auth = useAuth();
  const userId = accountId === undefined ? auth.userId : accountId;
  const isSignedIn =
    accountId === undefined || accountId === auth.userId ? auth.isSignedIn : accountId !== null;
  const client = useTeamClient(accountId);
  const organizationId = useSelectedTeam(accountId);
  const context = `${userId}:${organizationId}`;
  const currentContext = useRef(context);
  // oxlint-disable-next-line lecturn/no-unreasoned-state-sync -- publishes the committed team context to a ref that async actions check before applying results
  useLayoutEffect(() => {
    currentContext.current = context;
  }, [context]);
  const [detail, setDetail] = useState<{ context: string; value: TeamDetail } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [version, setVersion] = useState(0);
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [seats, setSeats] = useState(5);
  const [interval, setInterval] = useState<"month" | "year">("month");
  const [preview, setPreview] = useState<TeamSeatPreview | null>(null);
  const [providers, setProviders] = useState<readonly string[] | null>(null);
  const [publish, setPublish] = useState(true);
  // oxlint-disable-next-line lecturn/no-unreasoned-state-sync -- loads the selected team's detail from the relay client, ignoring answers for a stale team
  useEffect(() => {
    let disposed = false;
    // oxlint-disable-next-line react/set-state-in-effect -- A new team or reload clears the last load's failure and seat preview as its request starts.
    setError(null);
    setPreview(null);
    if (organizationId)
      void client.detail(organizationId).then(
        (value) => {
          if (disposed) return;
          setDetail({ context, value });
          setSeats(Math.max(5, value.organization.purchasedSeats));
          setInterval(value.billing?.interval ?? "month");
          setProviders(value.organization.policy.allowedProviders);
          setPublish(value.organization.policy.publishAgentActivity);
        },
        (cause: unknown) => {
          if (!disposed) setError(thrownErrorMessage(cause, m) ?? m(msg("Could not load team.")));
        },
      );
    return () => {
      disposed = true;
    };
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- An action bumps version to load the team again.
  }, [client, context, organizationId, version]);
  const data = detail?.context === context ? detail.value : null;
  async function run(action: () => Promise<unknown>, refresh = true) {
    if (busy) return;
    const expected = context;
    setBusy(true);
    setError(null);
    try {
      await action();
      if (refresh && currentContext.current === expected) setVersion((value) => value + 1);
    } catch (cause) {
      if (currentContext.current === expected)
        setError(thrownErrorMessage(cause, m) ?? gt("Could not complete action."));
    }
    setBusy(false);
  }
  if (!isSignedIn || !userId)
    return (
      <p className="p-6">
        <T>Sign in to manage a team.</T>
      </p>
    );
  const admin = data?.organization.role === "owner" || data?.organization.role === "admin";
  const owner = data?.organization.role === "owner";
  return (
    <div className="space-y-6 p-6">
      <header>
        <p className="text-xs uppercase tracking-widest text-primary">
          <T>Lecturn Teams</T>
        </p>
        <h2 className="mt-2 text-2xl">
          <T>One company. Your own workspace.</T>
        </h2>
        <p className="mt-2 text-sm text-muted-foreground">
          <T>
            Manage seats centrally. Members retain private environments, projects and provider
            credentials.
          </T>
        </p>
      </header>
      {picker}
      <TeamSelector key={`${userId}:${version}`} accountId={accountId} />
      <Button variant="outline" disabled={busy} onClick={() => setVersion((value) => value + 1)}>
        <T>Refresh team status</T>
      </Button>
      {new URLSearchParams(window.location.search).get("checkout") === "complete" && (
        <p role="status" className="text-sm text-muted-foreground">
          <T>
            Checkout returned. Refresh team status while payment confirmation arrives. Seats become
            available after your payment is confirmed.
          </T>
        </p>
      )}
      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
      <fieldset disabled={busy} className="min-w-0 space-y-6 disabled:opacity-70">
        {!organizationId ? (
          <form
            className="space-y-3"
            onSubmit={(event) => {
              event.preventDefault();
              void run(async () => {
                await client.create(name.trim());
                const list = await client.list();
                const created = list.organizations.find((org) => org.name === name.trim());
                if (created && currentContext.current === context) {
                  selectTeam(userId, created.organizationId);
                  try {
                    localStorage.setItem(`lecturn.team.${userId}`, created.organizationId);
                  } catch {
                    /* Session-only selection. */
                  }
                }
              });
            }}
          >
            <h3 className="text-lg">
              <T>Create your company</T>
            </h3>
            <label className="block text-sm">
              <T>Company name</T>
              <input
                className={`${inputClass} mt-2`}
                required
                maxLength={100}
                value={name}
                onChange={(event) => setName(event.target.value)}
              />
            </label>
            <Button type="submit">
              <T>Create company</T>
            </Button>
          </form>
        ) : !data ? (
          <p role="status">
            <T>Loading team…</T>
          </p>
        ) : (
          <>
            <section className="border-b pb-5">
              <h3 className="text-xl">{data.organization.name}</h3>
              <p className="mt-2 text-sm">
                {gt(
                  "{assigned} assigned / {purchased, plural, one {{purchased} purchased seat} other {{purchased} purchased seats}}",
                  {
                    assigned: data.organization.assignedSeats,
                    purchased: data.organization.purchasedSeats,
                  },
                )}{" "}
                ·{" "}
                {data.billing
                  ? resolveMessage(
                      TEAM_BILLING_STATE_LABELS[data.billing.state] ?? data.billing.state,
                    )
                  : data.organization.hasAccess
                    ? gt("Access active")
                    : gt("Access inactive")}
              </p>
              <p className="mt-1 text-xs text-muted-foreground">
                <T>
                  Three managed environments per assigned seat. Invitations never purchase seats.
                </T>
              </p>
            </section>
            {admin && (
              <section className="space-y-3">
                <h3 className="text-lg">
                  <T>Members</T>
                </h3>
                <form
                  className="flex gap-2"
                  onSubmit={(event) => {
                    event.preventDefault();
                    void run(async () => {
                      await client.invite(organizationId, email.trim(), "member");
                      setEmail("");
                    });
                  }}
                >
                  <input
                    aria-label={gt("Invite email")}
                    className={inputClass}
                    type="email"
                    required
                    placeholder="colleague@example.com"
                    value={email}
                    onChange={(event) => setEmail(event.target.value)}
                  />
                  <Button type="submit">
                    <T>Invite</T>
                  </Button>
                </form>
                {data.members.map((member) => (
                  <div
                    key={member.userId}
                    className="flex flex-col items-stretch gap-2 border-b py-3 sm:flex-row sm:flex-wrap sm:items-center"
                  >
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-sm font-medium">{member.name || member.email}</p>
                      <p className="text-xs text-muted-foreground">
                        {resolveMessage(TEAM_ROLE_LABELS[member.role])} ·{" "}
                        {member.hasSeat ? gt("Seat assigned") : gt("No seat")}
                      </p>
                    </div>
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={
                        !member.hasSeat &&
                        data.organization.assignedSeats >= data.organization.purchasedSeats
                      }
                      onClick={() =>
                        void run(() => client.seat(organizationId, member.userId, !member.hasSeat))
                      }
                    >
                      {member.hasSeat ? gt("Revoke seat") : gt("Assign seat")}
                    </Button>
                    {member.role !== "owner" && (owner || member.role === "member") && (
                      <>
                        {owner && (
                          <Button
                            size="sm"
                            variant="ghost"
                            onClick={() =>
                              void run(() =>
                                client.role(
                                  organizationId,
                                  member.userId,
                                  member.role === "admin" ? "member" : "admin",
                                ),
                              )
                            }
                          >
                            {member.role === "admin" ? gt("Make member") : gt("Make admin")}
                          </Button>
                        )}
                        <Button
                          size="sm"
                          variant="ghost"
                          onClick={() =>
                            void run(() => client.removeMember(organizationId, member.userId))
                          }
                        >
                          <T>Remove</T>
                        </Button>
                      </>
                    )}
                  </div>
                ))}
                {data.invitations.map((invite) => (
                  <div
                    key={invite.id}
                    className="flex flex-col items-stretch justify-between gap-2 text-sm sm:flex-row sm:items-center"
                  >
                    <span>{gt("{email} · Invited", { email: invite.email })}</span>
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={() =>
                        void run(() => client.revokeInvitation(organizationId, invite.id))
                      }
                    >
                      <T>Revoke invitation</T>
                    </Button>
                  </div>
                ))}
                <p className="text-xs text-muted-foreground">
                  <T>
                    Revoking a seat or removing a member stops their company-funded Connect access
                    immediately. Personal access stays theirs.
                  </T>
                </p>
              </section>
            )}
            {owner && data.billing && (
              <section className="space-y-3">
                <h3 className="text-lg">
                  <T>Seats and billing</T>
                </h3>
                <div className="flex gap-3">
                  <label className="flex-1 text-sm">
                    <T>Purchased seats</T>
                    <input
                      className={`${inputClass} mt-1`}
                      type="number"
                      min={Math.max(5, data.organization.assignedSeats)}
                      max={20}
                      step={1}
                      value={seats}
                      onChange={(event) => {
                        setSeats(Number(event.target.value));
                        setPreview(null);
                      }}
                    />
                  </label>
                  <label className="flex-1 text-sm">
                    <T>Billing interval</T>
                    {data.organization.purchasedSeats > 0 ? (
                      <span className="mt-1 block rounded-md border px-3 py-2">
                        {data.billing.interval === "year"
                          ? gt("Annually")
                          : data.billing.interval === "month"
                            ? gt("Monthly")
                            : gt("Not available")}
                      </span>
                    ) : (
                      <select
                        className={`${inputClass} mt-1`}
                        value={interval}
                        onChange={(event) =>
                          setInterval(event.target.value === "year" ? "year" : "month")
                        }
                      >
                        <option value="month">
                          <T>Monthly</T>
                        </option>
                        <option value="year">
                          <T>Annually</T>
                        </option>
                      </select>
                    )}
                  </label>
                </div>
                {data.organization.purchasedSeats === 0 ? (
                  <Button
                    disabled={!data.billing.checkoutEnabled}
                    onClick={() =>
                      void run(async () => {
                        const url = await client.checkout(organizationId, interval, seats);
                        if (currentContext.current === context) window.location.assign(url);
                      })
                    }
                  >
                    <T>Continue to secure checkout</T>
                  </Button>
                ) : (
                  <div className="flex flex-wrap gap-2">
                    <Button
                      onClick={() =>
                        void run(async () => {
                          const value = await client.previewSeats(organizationId, seats);
                          if (currentContext.current === context) setPreview(value);
                        }, false)
                      }
                    >
                      {data.billing.pendingSeats !== null &&
                      seats === data.organization.purchasedSeats
                        ? gt("Keep current seats")
                        : gt("Preview seat change")}
                    </Button>
                    <Button
                      variant="outline"
                      onClick={() =>
                        void run(async () => {
                          const url = await client.portal(organizationId);
                          if (currentContext.current === context) window.location.assign(url);
                        })
                      }
                    >
                      <T>Payment details and invoices</T>
                    </Button>
                  </div>
                )}
                {preview && (
                  <div className="space-y-2 rounded-lg border border-primary/30 p-3">
                    <p className="text-sm">
                      {gt(
                        "{count, plural, one {Change to {count} seat. Due now: {amount}.} other {Change to {count} seats. Due now: {amount}.}}",
                        {
                          count: preview.quantity,
                          amount: new Intl.NumberFormat(undefined, {
                            style: "currency",
                            currency: preview.currency,
                          }).format(preview.amountDue / 100),
                        },
                      )}
                    </p>
                    <p className="text-xs text-muted-foreground">
                      {gt(
                        "Effective {date}. New capacity is available after payment confirmation; reductions apply at renewal.",
                        { date: new Date(preview.effectiveAt * 1000).toLocaleDateString() },
                      )}
                    </p>
                    <Button
                      onClick={() =>
                        void run(async () => {
                          await client.confirmSeats(organizationId, preview.id);
                          setPreview(null);
                        })
                      }
                    >
                      <T>Confirm seat change</T>
                    </Button>
                  </div>
                )}
                {data.billing.pendingSeats !== null && (
                  <p className="text-sm">
                    {gt(
                      "{count, plural, one {{count} seat scheduled for renewal.} other {{count} seats scheduled for renewal.}}",
                      { count: data.billing.pendingSeats },
                    )}
                  </p>
                )}
              </section>
            )}
            {admin && (
              <section className="space-y-3">
                <h3 className="text-lg">
                  <T>Managed settings</T>
                </h3>
                <fieldset className="space-y-2">
                  <legend className="mb-2 text-sm font-medium">
                    <T>Allowed providers</T>
                  </legend>
                  <label className="flex min-h-9 items-center gap-2 text-sm">
                    <input
                      type="checkbox"
                      checked={providers === null}
                      onChange={(event) =>
                        setProviders(
                          event.target.checked
                            ? null
                            : providerClients.definitions.map((provider) => provider.driverKind),
                        )
                      }
                    />
                    <T>Allow all providers, including new providers</T>
                  </label>
                  {providers !== null && (
                    <div className="grid grid-cols-2 gap-2">
                      {providerClients.definitions.map((provider) => (
                        <label
                          key={provider.driverKind}
                          className="flex min-h-9 items-center gap-2 text-sm"
                        >
                          <input
                            type="checkbox"
                            checked={providers.includes(provider.driverKind)}
                            onChange={(event) =>
                              setProviders(
                                event.target.checked
                                  ? [...providers, provider.driverKind]
                                  : providers.filter((value) => value !== provider.driverKind),
                              )
                            }
                          />
                          {provider.label}
                        </label>
                      ))}
                    </div>
                  )}
                  {providers?.length === 0 && (
                    <p className="text-xs text-muted-foreground">
                      <T>No providers will be allowed on company-funded environments.</T>
                    </p>
                  )}
                </fieldset>
                <label className="flex items-center gap-2 text-sm">
                  <input
                    type="checkbox"
                    checked={publish}
                    onChange={(event) => setPublish(event.target.checked)}
                  />
                  <T>Allow company environments to publish agent activity</T>
                </label>
                <Button
                  variant="outline"
                  onClick={() =>
                    void run(() =>
                      client.policy(organizationId, {
                        allowedProviders: providers,
                        publishAgentActivity: publish,
                      }),
                    )
                  }
                >
                  <T>Save policy</T>
                </Button>
              </section>
            )}
            {admin && (
              <section className="space-y-3">
                <h3 className="text-lg">
                  <T>Environment inventory</T>
                </h3>
                {data.environments.length === 0 && (
                  <p className="text-sm text-muted-foreground">
                    <T>No company-funded environments yet.</T>
                  </p>
                )}
                {data.environments.map((env) => (
                  <div key={env.environmentId} className="border-b py-2 text-sm">
                    <span>{env.name}</span>
                    <span className="float-right text-muted-foreground">
                      {resolveMessage(ENVIRONMENT_STATUS_LABELS[env.status])}
                    </span>
                    <p className="text-xs text-muted-foreground">
                      {data.members.find((member) => member.userId === env.userId)?.email ??
                        env.userId}
                    </p>
                  </div>
                ))}
              </section>
            )}
            {admin && (
              <section className="space-y-3">
                <h3 className="text-lg">
                  <T>Audit history</T>
                </h3>
                {data.audit.length === 0 && (
                  <p className="text-sm text-muted-foreground">
                    <T>No recorded changes.</T>
                  </p>
                )}
                {data.audit.map((entry) => (
                  <div key={entry.id} className="border-b py-2 text-sm">
                    <p>{resolveMessage(AUDIT_LABELS[entry.action] ?? UNKNOWN_AUDIT_LABEL)}</p>
                    <p className="text-xs text-muted-foreground">
                      {data.members.find((member) => member.userId === entry.actorUserId)?.email ??
                        entry.actorUserId}{" "}
                      · {new Date(entry.createdAt * 1000).toLocaleString()}
                    </p>
                  </div>
                ))}
              </section>
            )}
          </>
        )}
      </fieldset>
    </div>
  );
}
