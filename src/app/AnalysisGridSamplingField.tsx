import { uiText } from '../shared/ui-language';
import { useSamplingDefault } from './AnalysisSamplingDefaults';
export { ANALYSIS_PUPIL_SAMPLING_OPTIONS } from '../commands/pupil-sampling';

export function usePupilSampling(defaultSize: number) {
  return useSamplingDefault<number>('pupil', defaultSize);
}

type AnalysisGridSamplingFieldProps = {
  value: string | number;
  options: readonly (string | number)[];
  onValueChange: (value: string) => void;
  label?: string;
  title?: string;
};

export function AnalysisGridSamplingField({
  value,
  options,
  onValueChange,
  label = 'Pupil sampling',
  title,
}: AnalysisGridSamplingFieldProps) {
  return (
    <label className="analysis-window-field">
      <span>{uiText(label)}</span>
      <select
        value={String(value)}
        onChange={(event) => onValueChange(event.target.value)}
        title={title}
      >
        {options.map((option) => {
          const optionValue = String(option);
          return (
            <option key={optionValue} value={optionValue}>
              {optionValue} × {optionValue}
            </option>
          );
        })}
      </select>
    </label>
  );
}
