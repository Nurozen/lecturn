import {
  contextualTranscriptOutcome,
  contextualDisclosurePreview,
} from "@lecturn/client-runtime/state/contextual";
import { T, useGT, useMessages } from "gt-react-native";
import { GlassCard } from "../../components/GlassCard";
import { useAtomValue } from "@effect/atom-react";
import { useNavigation, type NavigationProp } from "@react-navigation/native";
import type { EnvironmentId, MessageId, ThreadId } from "@lecturn/contracts";
import { Pressable } from "react-native";
import { AppText as Text } from "../../components/ui/AppText";
import { contextualEnvironment } from "../../state/contextual";
import { serverEnvironment } from "../../state/server";
import { useEnvironmentQuery } from "../../state/query";

export function ContextualMessageDisclosure({
  environmentId,
  threadId,
  messageId,
}: {
  environmentId: EnvironmentId;
  threadId: ThreadId;
  messageId: MessageId;
}) {
  const gt = useGT();
  const m = useMessages();
  const navigation =
    useNavigation<
      NavigationProp<{ Contextual: { environmentId: string; threadId: string; messageId: string } }>
    >();
  const config = useAtomValue(serverEnvironment.configValueAtom(environmentId));
  const supported = config?.environment.capabilities.contextual === true;
  const disclosures = useEnvironmentQuery(
    supported
      ? contextualEnvironment.disclosures({
          environmentId,
          input: { threadId, messageId, limit: 1 },
        })
      : null,
  );
  const status = useEnvironmentQuery(
    supported ? contextualEnvironment.status({ environmentId, input: { threadId } }) : null,
  );
  const preparation = disclosures.data?.preparation ?? status.data?.preparation;
  const outcome =
    preparation?.task.messageId === messageId ? contextualTranscriptOutcome(preparation, m) : null;
  const item = disclosures.data?.items[0];
  const preview = item ? contextualDisclosurePreview(item, m) : null;
  if (!item && !outcome) return null;
  return (
    <GlassCard
      tone="accent"
      radius={18}
      className="mt-2 self-start max-w-[90%] px-4 py-3 gap-2"
      accessibilityLabel={gt("Contextual message")}
    >
      <Text className="text-xs font-lecturn-bold text-primary">
        <T>Contextual</T>
      </Text>
      {outcome ? <Text className="text-sm text-foreground-muted">{outcome}</Text> : null}
      {item ? (
        <Text className="text-sm text-foreground">
          {item.retention === "forgotten"
            ? gt("Context forgotten")
            : item.retention === "expired"
              ? gt("Context expired")
              : item.retention === "source-deleted"
                ? gt("Context source-deleted", {
                    $context: "the source of the added context was deleted",
                  })
                : item.receipt.acceptance === "accepted" && item.receipt.evidenceIncluded
                  ? gt("Context added to this message")
                  : item.receipt.disposition === "skipped"
                    ? gt("No context was added")
                    : item.receipt.acceptance === "unknown"
                      ? gt("Context delivery could not be confirmed")
                      : gt("Context was not delivered")}
        </Text>
      ) : null}
      {preview ? <Text className="text-sm leading-relaxed text-foreground">{preview}</Text> : null}
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={gt("Inspect Contextual for this message")}
        className="min-h-11 justify-center"
        onPress={() => navigation.navigate("Contextual", { environmentId, threadId, messageId })}
      >
        <Text className="text-sm text-primary">
          {item ? gt("View original sources") : gt("Review Contextual settings")}
        </Text>
      </Pressable>
    </GlassCard>
  );
}
