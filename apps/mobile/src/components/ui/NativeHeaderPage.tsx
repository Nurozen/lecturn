import { useNavigation } from "@react-navigation/native";
import type { ReactNode } from "react";
import { View } from "react-native";

import { AppBar } from "./AppBar";

interface NativeHeaderPageProps {
  readonly title: string;
  /** Defaults to going back in the stack. */
  readonly onBack?: () => void;
  readonly children: ReactNode;
}

/**
 * A Lecturn page drawing its one `AppBar` above the body, on both platforms. iOS writes the title
 * to the route's native bar; Android draws the bar in-tree with the pane's sidebar toggle.
 */
export function NativeHeaderPage(props: NativeHeaderPageProps) {
  const navigation = useNavigation();
  const goBack = () => {
    if (navigation.canGoBack()) navigation.goBack();
  };
  return (
    <View className="flex-1">
      <AppBar title={props.title} onBack={props.onBack ?? goBack} />
      {props.children}
    </View>
  );
}
