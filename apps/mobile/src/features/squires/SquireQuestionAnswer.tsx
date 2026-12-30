import { scopeProjectRef, scopeThreadRef } from "@lecturn/client-runtime/environment";
import { UnknownUnionMember, type EnvironmentId, type ThreadId } from "@lecturn/contracts";
import { useGT } from "gt-react-native";
import { useState } from "react";
import { View } from "react-native";

import { AppTextInput as TextInput } from "../../components/ui/AppText";
import {
  setPendingUserInputCustomAnswer,
  togglePendingUserInputOptionSelection,
  type PendingUserInputDraftAnswer,
} from "@lecturn/client-runtime/state/pending-user-input";
import { useProject, useQuietThreadShell } from "../../state/entities";
import { PendingApprovalOptions } from "../threads/PendingApprovalCard";
import { PendingUserInputQuestionList } from "../threads/PendingUserInputCard";
import { RequestActionButton } from "../threads/RequestActionButton";
import {
  squireApprovalAnswer,
  squireSeededDrafts,
  squireUserInputAnswer,
  squireUserInputQuestions,
  type SquireAnswer,
  type SquireQuestionPayload,
  type SquireUserInputRequest,
} from "./squireApproval.logic";

/**
 * The thread's own request controls, fed from the card's live copy of the request
 * and answered through `squire.items.act`, so the thread need not be the selected one.
 */
export function SquireQuestionAnswer(props: {
  readonly environmentId: EnvironmentId;
  readonly payload: SquireQuestionPayload;
  /** The card's title, which the card already shows. */
  readonly title: string;
  readonly disabled: boolean;
  readonly onAnswer: (answer: SquireAnswer) => Promise<boolean>;
}) {
  const request = props.payload.request;
  if (request === undefined || request instanceof UnknownUnionMember) return null;
  if (request.type === "approval") {
    return (
      <View className="gap-2.5">
        <PendingApprovalOptions
          options={request.options}
          disabled={props.disabled}
          onRespond={(decision) => void props.onAnswer(squireApprovalAnswer(decision))}
        />
      </View>
    );
  }
  return <UserInputAnswer {...props} threadId={props.payload.threadId} request={request} />;
}

function UserInputAnswer(props: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly request: SquireUserInputRequest;
  readonly title: string;
  readonly disabled: boolean;
  readonly onAnswer: (answer: SquireAnswer) => Promise<boolean>;
}) {
  const gt = useGT();
  const thread = useQuietThreadShell(scopeThreadRef(props.environmentId, props.threadId));
  const project = useProject(
    thread === null ? null : scopeProjectRef(props.environmentId, thread.projectId),
  );
  const questions = squireUserInputQuestions(props.request, props.title);
  const [drafts, setDrafts] = useState<Record<string, PendingUserInputDraftAnswer>>({});
  const answer = squireUserInputAnswer(questions, drafts);
  const shown = squireSeededDrafts(questions, drafts);
  return (
    <View className="gap-3">
      <PendingUserInputQuestionList
        environmentId={props.environmentId}
        threadId={props.threadId}
        workspaceRoot={thread?.worktreePath ?? project?.workspaceRoot ?? null}
        questions={questions}
        drafts={shown}
        disabled={props.disabled}
        onSelectOption={(question, optionValue) =>
          setDrafts((current) => ({
            ...current,
            [question.id]: togglePendingUserInputOptionSelection(
              question,
              current[question.id],
              optionValue,
            ),
          }))
        }
        // Question attachments bind to the selected thread, so the card takes text only.
        renderCustomAnswer={(question, draft) => (
          <TextInput
            accessibilityLabel={gt("Other answer for {header}", { header: question.header })}
            placeholder={gt("Other answer")}
            value={draft?.customAnswer ?? ""}
            editable={!props.disabled}
            onChangeText={(value) =>
              setDrafts((current) => ({
                ...current,
                [question.id]: setPendingUserInputCustomAnswer(
                  question,
                  current[question.id],
                  value,
                ),
              }))
            }
            className="text-sm"
          />
        )}
      />
      <RequestActionButton
        label={gt("Submit answers")}
        size="large"
        tone={answer === null ? "secondary" : "primary"}
        disabled={props.disabled || answer === null}
        onPress={() => {
          if (answer !== null) void props.onAnswer(answer);
        }}
      />
    </View>
  );
}
