/** The editable prefix of a `Bash(<prefix>:*)` rule, as the Allow card and the "Always allow?" hint show it. */
export function PrefixInput({
  value,
  part,
  disabled,
  invalid,
  onChange
}: {
  value: string
  /** The command part the prefix is for, named for screen readers. */
  part: string
  disabled: boolean
  invalid: boolean
  onChange: (value: string) => void
}) {
  return (
    <input
      type="text"
      className="allow-prefix"
      value={value}
      spellCheck={false}
      disabled={disabled}
      aria-label={`Prefix for ${part}`}
      aria-invalid={invalid}
      onChange={(e) => onChange(e.target.value)}
    />
  )
}
