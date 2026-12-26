// Capture-only (not for merge): the pull request merge button outside its page, which needs GitHub.
import { useEffect, useState } from "react";
import { Modal, View } from "react-native";

import { SplitButton } from "../../components/ui/SplitButton";
import { PullRequestGlyph } from "../pull-requests/pullRequestGlyphs";
import { getNativeShowcaseScene } from "./nativeShowcaseScene";

const ACTIONS = [
  { id: "merge", title: "Create a merge commit", state: "on" as const },
  { id: "squash", title: "Squash and merge", state: "off" as const },
  { id: "rebase", title: "Rebase and merge", state: "off" as const },
];
const noop = () => {};

export function CaptureSplitButton() {
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    if (process.env.EXPO_PUBLIC_SHOWCASE !== "1") return;
    const timer = setInterval(() => setVisible(getNativeShowcaseScene()?.startsWith("split-") === true), 300);
    return () => clearInterval(timer);
  }, []);
  if (!visible) return null;
  return (
    <Modal visible animationType="none">
      <View className="flex-1 justify-center gap-6 bg-screen p-6">
        {([{}, { loading: true, label: "Working…" }, { disabled: true }] as const).map((state, index) => (
          <SplitButton
            key={index}
            label="Merge pull request"
            icon={PullRequestGlyph.merged}
            onPress={noop}
            menuTitle={index === 0 ? "Merge options" : `Merge options ${index}`}
            actions={ACTIONS}
            onPressAction={noop}
            {...state}
          />
        ))}
      </View>
    </Modal>
  );
}
