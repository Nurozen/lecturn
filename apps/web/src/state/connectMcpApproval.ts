import {
  type ConnectMcpApprovalCall,
  createConnectMcpApprovalCommand,
} from "@lecturn/client-runtime/state/connectMcpApproval";
import { runAtomCommand, squashAtomCommandFailure } from "@lecturn/client-runtime/state/runtime";
import type { EnvironmentId } from "@lecturn/contracts";
import * as Result from "effect/Result";

import { connectionAtomRuntime } from "../connection/runtime";
import { appAtomRegistry } from "../rpc/atomRegistry";

const connectMcpApproval = createConnectMcpApprovalCommand(connectionAtomRuntime);

/**
 * One agent sign-in call to `environmentId`, sent with `accountId`'s Lecturn Connect session.
 * Without an account it uses the only signed-in one.
 */
export async function runConnectMcpApproval(
  environmentId: EnvironmentId,
  accountId: string | undefined,
  call: ConnectMcpApprovalCall,
) {
  const result = await runAtomCommand(
    appAtomRegistry,
    connectMcpApproval,
    { environmentId, call, ...(accountId === undefined ? {} : { accountId }) },
    { reportFailure: false },
  );
  return result._tag === "Success"
    ? Result.succeed(result.value)
    : Result.fail(squashAtomCommandFailure(result));
}
