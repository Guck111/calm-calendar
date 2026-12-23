// Settings: the choice of a font.
import { t } from "@/shared/i18n";
import { FONT_NAMES, type FontChoice, type FontId, fontStack } from "@/shared/lib/appearance";
import s from "./Settings.module.css";

/** font list: the style font first, each font shown in itself */
export const FontSelect = ({
  label,
  value,
  fonts,
  styleFont,
  onChange,
}: {
  label: string;
  value: FontChoice;
  fonts: readonly FontId[];
  styleFont: FontId;
  onChange: (v: FontChoice) => void;
}) => (
  <label className={s.field}>
    <span>{label}</span>
    <select
      className={s.select}
      value={value}
      style={{ fontFamily: fontStack(value === "auto" ? styleFont : value) }}
      onChange={(e) => onChange(e.target.value as FontChoice)}
    >
      <option value="auto" style={{ fontFamily: fontStack(styleFont) }}>
        {t.settings.fontAuto(FONT_NAMES[styleFont])}
      </option>
      {fonts.map((id) => (
        <option key={id} value={id} style={{ fontFamily: fontStack(id) }}>
          {FONT_NAMES[id]}
        </option>
      ))}
    </select>
  </label>
);
