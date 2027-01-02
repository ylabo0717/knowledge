import { useTranslations } from 'next-intl';
import {
  Combobox,
  ComboboxContent,
  ComboboxEmpty,
  ComboboxInput,
  ComboboxItem,
  ComboboxList,
} from '../../../components/ui/combobox';

export type TimeZoneOption = { value: string; label: string };

/** 時間帯の名前。一覧にない値なら、その値のまま出す */
export const labelOf = (zones: readonly TimeZoneOption[], timeZone: string): string =>
  zones.find(({ value }) => value === timeZone)?.label ?? timeZone;

/** 時間帯を選ぶ欄。400 を超えるので、地域の名前か呼び名の一部を打って絞る */
export function TimeZoneField({
  zones,
  defaultValue,
}: {
  zones: TimeZoneOption[];
  defaultValue: string;
}) {
  const t = useTranslations('GlobalSettingsForm');
  return (
    <Combobox
      name="timeZone"
      defaultValue={defaultValue}
      items={zones}
      itemToLabel={(timeZone) => labelOf(zones, timeZone)}
    >
      <ComboboxInput placeholder={t('timeZonePlaceholder')} />
      <ComboboxContent>
        <ComboboxEmpty>{t('noTimeZone')}</ComboboxEmpty>
        <ComboboxList>
          {(state) =>
            (state.items as TimeZoneOption[]).map(({ value, label }) => (
              <ComboboxItem key={value} value={value} label={label}>
                <span className="wrap-anywhere min-w-0">{label}</span>
              </ComboboxItem>
            ))
          }
        </ComboboxList>
      </ComboboxContent>
    </Combobox>
  );
}
