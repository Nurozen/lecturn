import { useNavigation } from "@react-navigation/native";
import type { ReactNode } from "react";
import { Platform, View } from "react-native";

import { AppBar } from "./AppBar";

interface NativeHeaderPageProps {
  readonly title: string;
  /** Defaults to going back in the stack. */
  readonly onBack?: () => void;
  readonly children: ReactNode;
}

/**
 * A page whose route keeps its native header on iOS. On Android the route hides that header
 * (`Stack.tsx`) and the page draws the pane's `AppBar`, which carries the sidebar toggle.
 */
export function NativeHeaderPage(props: NativeHeaderPageProps) {
  if (Platform.OS !== "android") return props.children;
  return <AndroidHeaderPage {...props} />;
}

function AndroidHeaderPage(props: NativeHeaderPageProps) {
  const navigation = useNavigation();
  const goBack = () => {
    if (navigation.canGoBack()) navigation.goBack();
  };
  return (
    <View className="flex-1">
      <AppBar embedded title={props.title} onBack={props.onBack ?? goBack} />
      {props.children}
    </View>
  );
}
