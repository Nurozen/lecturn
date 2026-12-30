import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import { McpServer } from "effect/ai";

import * as McpInvocationContext from "../../McpInvocationContext.ts";

/**
 * Which of Lecturn's own tools an agent in a connected app's thread may use. Before a tool that
 * names a project or thread is `true`, its handler must call `assertProjectReach`. A tool missing
 * here is hidden and refused, and `AgentContextBudget.test.ts` fails until it is listed.
 */
export const APP_THREAD_TOOLS: Readonly<Record<string, boolean>> = {
  ci_logs: false,
  ci_rerun: false,
  comment_on_issue: false,
  create_issue: false,
  create_threads: true,
  delegate_task: true,
  delete_scheduled_task: true,
  device_close: true,
  device_list: true,
  device_open: true,
  device_screenshot: true,
  html_preview: true,
  html_render: true,
  lecturn_apps_list: true,
  lecturn_attachment_discard: true,
  lecturn_attachment_prepare_upload: true,
  lecturn_background_wait: true,
  lecturn_environment_link: true,
  lecturn_environment_links: true,
  lecturn_environment_preferences_update: true,
  lecturn_environment_read: true,
  lecturn_environment_unlink: true,
  lecturn_feedback: false,
  lecturn_pending_request: true,
  lecturn_preview_close: true,
  lecturn_preview_list: true,
  lecturn_project_clone: true,
  lecturn_project_create: true,
  lecturn_project_delete: true,
  lecturn_project_list: true,
  lecturn_project_read: true,
  lecturn_project_update: true,
  lecturn_queue: true,
  lecturn_submit_output: true,
  lecturn_theme_read: true,
  lecturn_theme_set: true,
  lecturn_thread_configure: true,
  lecturn_thread_interrupt: true,
  lecturn_thread_launch: true,
  lecturn_thread_list: true,
  lecturn_thread_organize: true,
  lecturn_thread_read: true,
  lecturn_thread_search: true,
  lecturn_thread_send: true,
  lecturn_thread_send_attachments: true,
  lecturn_thread_transfer: true,
  lecturn_thread_update: true,
  lecturn_thread_wait: true,
  lecturn_workflow: false,
  lecturn_workflow_stop: true,
  lecturn_worktree_handoff: true,
  lecturn_worktree_list: true,
  lecturn_worktree_status: true,
  link_issue: false,
  link_pull_request: true,
  link_pull_requests: true,
  list_issues: false,
  list_scheduled_tasks: true,
  list_thread_issues: false,
  list_thread_pull_requests: true,
  orchestrator_capabilities: true,
  preview_act: true,
  preview_dialog: true,
  preview_evaluate: true,
  preview_navigate: true,
  preview_open: true,
  preview_recording_start: true,
  preview_recording_stop: true,
  preview_resize: true,
  preview_set_appearance: true,
  preview_snapshot: true,
  preview_status: true,
  preview_wait_for: true,
  pull_request_create: false,
  pull_request_list: false,
  pull_request_merge: false,
  pull_request_read: false,
  pull_request_respond: false,
  pull_request_review: false,
  pull_request_update: false,
  read_issue: false,
  read_pull_request_guide: true,
  request_secret: true,
  run_scheduled_task_now: true,
  schedule_task: true,
  send_to_user: true,
  set_issue_state: false,
  task_cancel: true,
  task_status: true,
  tool_search: true,
  unlink_issue: false,
  unlink_pull_request: true,
  unlink_pull_requests: true,
  unwatch_pull_request: true,
  watch_pull_request: true,
  write_pull_request_guides: true,
};

export const mayUseTool = (
  scope: McpInvocationContext.McpInvocationScope | undefined,
  tool: string,
): boolean => scope?.app === undefined || APP_THREAD_TOOLS[tool] === true;

/** A refused tool answers as if it did not exist, so an app's own tool of that name still runs. */
export const layerAppThreadTools = McpServer.visibility(
  // Untraced: it runs once per tool on every list request.
  Effect.fnUntraced(function* ({ method, target }: McpServer.MiddlewareOptions) {
    if (method !== "tools/list" && method !== "tools/call") return true;
    const scope = yield* Effect.serviceOption(McpInvocationContext.McpInvocationContext);
    return mayUseTool(Option.getOrUndefined(scope), target);
  }),
  { global: true },
);
