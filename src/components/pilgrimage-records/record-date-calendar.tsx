import type { PilgrimageDateRange } from '@/lib/pilgrimage-record-query';
import 'dayjs/locale/ja';
import 'dayjs/locale/zh-cn';
import { useTranslation } from 'react-i18next';
import DateTimePicker from 'react-native-dates-picker';
import { useTheme, YStack } from 'tamagui';

type Props = { range: PilgrimageDateRange; onChange: (range: PilgrimageDateRange) => void };

export function RecordDateCalendar({ range, onChange }: Props) {
  const { i18n } = useTranslation();
  const theme = useTheme();
  const color = theme['color-12'].val;

  return (
    <YStack bg="background" rounded={7} p="7px">
      <DateTimePicker
        mode="range"
        format="YYYY-MM-DD"
        locale={(i18n.resolvedLanguage ?? i18n.language).toLowerCase()}
        firstDayOfWeek={1}
        displayFullDays
        startDate={range.startDate || null}
        endDate={range.endDate || null}
        onChange={({ startDate, endDate }) => {
          // With format set, the picker returns local date strings and omits an incomplete end.
          if (typeof startDate !== 'string') return;
          const end = typeof endDate === 'string' ? endDate : '';
          if (range.endDate) {
            // The picker adjusts one endpoint. A tap after a complete filter starts a fresh range.
            onChange({ startDate: end && startDate === range.startDate ? end : startDate, endDate: '' });
          } else {
            // Tapping the start again selects just that day.
            onChange({ startDate, endDate: startDate === range.startDate && !end ? startDate : end });
          }
        }}
        selectedItemColor={theme.primary.val}
        headerButtonColor={color}
        headerTextStyle={{ color }}
        calendarTextStyle={{ color }}
        weekDaysTextStyle={{ color: theme['color-11'].val }}
        weekDaysContainerStyle={{ borderColor: theme['color-5'].val }}
      />
    </YStack>
  );
}
