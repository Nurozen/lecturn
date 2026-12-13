import { hasPhoneConnectAccount } from "../lib/androidHostAccess";
import { phoneManagedRelayLayer } from "./phoneManagedRelay";
import { DpopProof, ManagedRelay } from "@lecturn/client-runtime/relay";
import { RelayWebClientId } from "@lecturn/contracts/relay";
import * as Layer from "effect/Layer";

import { loadOrCreateProofKey } from "./dpop";

const layerRelayDpopSigner = DpopProof.layerSigner({
  keyStore: "indexed-db",
  loadOrCreateKey: loadOrCreateProofKey(),
});

export const layer = (relayUrl: string) =>
  (hasPhoneConnectAccount()
    ? phoneManagedRelayLayer
    : ManagedRelay.layer({ relayUrl, clientId: RelayWebClientId })
  ).pipe(Layer.provideMerge(layerRelayDpopSigner));
