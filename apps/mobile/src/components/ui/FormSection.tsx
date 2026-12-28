import { GlassCard } from "../GlassCard";
import { AppText as Text, AppTextInput as TextInput } from "./AppText";
import type { FormFieldProps, FormSectionProps } from "./FormSection.types";
export type { FormFieldProps, FormSectionProps } from "./FormSection.types";

export function FormSection(props: FormSectionProps) {
  return (
    <GlassCard className="gap-2 p-4">
      <Text className="text-2xs font-lecturn-bold tracking-[1px] uppercase text-foreground-secondary">
        {props.title}
      </Text>
      {props.children}
    </GlassCard>
  );
}

export function FormField({ label: _label, ...props }: FormFieldProps) {
  return <TextInput {...props} className="rounded-[18px]" />;
}
