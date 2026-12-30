import { T, useGT } from "gt-react";
import type { DecisionFundedEnvironment } from "@lecturn/contracts";
import { settlePromise } from "@lecturn/client-runtime/state/runtime";
import { useEffect, useEffectEvent, useRef, useState } from "react";
import { decisionFundingAccountsClient } from "../../cloud/decisionFundingAccounts";
import { Button } from "../ui/button";

export function DecisionFundingAccounts({ accountId }: { accountId: string }) {
  return <AccountFunding key={accountId} accountId={accountId} />;
}
function AccountFunding({ accountId }: { accountId: string }) {
  const gt = useGT();
  const [rows, setRows] = useState<ReadonlyArray<DecisionFundedEnvironment>>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<DecisionFundedEnvironment | null>(null);
  const controller = useRef<AbortController | null>(null);
  const active = useRef(true);
  const load = async (next?: string) => {
    controller.current?.abort();
    const operation = new AbortController();
    controller.current = operation;
    setPending(true);
    setError(null);
    setConfirm(null);
    const settled = await settlePromise(() =>
      decisionFundingAccountsClient().list(accountId, next, operation.signal),
    );
    if (!active.current || operation.signal.aborted) return;
    if (settled._tag === "Success") {
      const result = settled.value;
      setRows((previous) =>
        next
          ? [
              ...previous,
              ...result.environments.filter(
                (row) => !previous.some((item) => item.environmentId === row.environmentId),
              ),
            ]
          : result.environments,
      );
      setCursor(result.nextCursor);
      setLoaded(true);
    } else {
      setError(gt("Funded hosts could not be loaded. Refresh or sign in again."));
    }
    setPending(false);
  };
  const loadOnMount = useEffectEvent(() => void load());
  // oxlint-disable-next-line lecturn/no-unreasoned-state-sync -- loads funded hosts after a microtask and aborts in-flight requests on unmount
  useEffect(() => {
    active.current = true;
    // Defer the external request so Strict Mode cleanup can cancel its first mount.
    queueMicrotask(() => {
      if (active.current) loadOnMount();
    });
    return () => {
      active.current = false;
      controller.current?.abort();
    };
    // The keyed child is recreated for every selected account.
  }, []);
  async function revoke() {
    if (!confirm || pending) return;
    const target = confirm;
    const operation = new AbortController();
    controller.current = operation;
    setPending(true);
    setError(null);
    const settled = await settlePromise(() =>
      decisionFundingAccountsClient().revoke(
        accountId,
        { environmentId: target.environmentId, expectedGeneration: target.generation },
        operation.signal,
      ),
    );
    if (!active.current || operation.signal.aborted) return;
    if (settled._tag === "Success") {
      setRows((previous) => previous.filter((row) => row.environmentId !== target.environmentId));
      setConfirm(null);
    } else {
      setError(
        gt("Funding could not be revoked. Refresh to check whether it changed, then try again."),
      );
    }
    setPending(false);
  }
  return (
    <section className="space-y-3 rounded-xl border p-4" aria-label={gt("Decisions funding")}>
      <h3 className="font-medium">
        <T>Decisions funding</T>
      </h3>
      <p className="text-sm text-muted-foreground">
        <T>
          Hosts using this account’s Decisions allowance. You can stop funding a host without access
          to its connection.
        </T>
      </p>
      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
      {!loaded && pending && (
        <p role="status">
          <T>Loading funded hosts…</T>
        </p>
      )}
      {loaded && rows.length === 0 && (
        <p className="text-sm text-muted-foreground">
          <T>This account is not funding any hosts.</T>
        </p>
      )}
      {rows.map((row) => (
        <div key={row.environmentId} className="space-y-2 rounded-lg border p-3">
          <p className="text-sm font-medium">{row.environmentLabel}</p>
          <p className="break-all text-xs text-muted-foreground">{row.environmentId}</p>
          {confirm?.environmentId === row.environmentId ? (
            <div
              role="group"
              aria-label={gt("Confirm stop funding {environmentLabel}", {
                environmentLabel: row.environmentLabel,
              })}
              className="space-y-2"
            >
              <p className="text-sm">
                <T>
                  Stop this host from using your Decisions allowance? Existing notes remain
                  available.
                </T>
              </p>
              <div className="flex gap-2">
                <Button disabled={pending} onClick={() => void revoke()}>
                  <T>Confirm stop funding</T>
                </Button>
                <Button variant="outline" disabled={pending} onClick={() => setConfirm(null)}>
                  <T>Cancel</T>
                </Button>
              </div>
            </div>
          ) : (
            <Button variant="outline" disabled={pending} onClick={() => setConfirm(row)}>
              <T>Stop funding</T>
            </Button>
          )}
        </div>
      ))}
      <div className="flex gap-2">
        <Button variant="outline" disabled={pending} onClick={() => void load()}>
          <T>Refresh funded hosts</T>
        </Button>
        {cursor && (
          <Button variant="outline" disabled={pending} onClick={() => void load(cursor)}>
            <T>Load more hosts</T>
          </Button>
        )}
      </div>
    </section>
  );
}
