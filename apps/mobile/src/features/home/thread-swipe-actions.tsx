// Capture-only (not for merge), F9 final run: "old" is this file as on the branch, "new" is it with gate/phone-cpu/rows.patch.
import { CAPTURE_ROWS_NEW } from "../showcase/captureSwitches";
import * as rowsNew from "./thread-swipe-actions-new";
import * as rowsOld from "./thread-swipe-actions-old";

const rows = CAPTURE_ROWS_NEW ? rowsNew : rowsOld;
export const ThreadSwipeable = rows.ThreadSwipeable;
export const SwipeableScrollGateProvider = rows.SwipeableScrollGateProvider;
export const useSwipeableScrollGate = rows.useSwipeableScrollGate;
