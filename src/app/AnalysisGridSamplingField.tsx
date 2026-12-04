import { uiText } from '../shared/ui-language';
import { useEffect, useState } from 'react';
import { PUPIL_SAMPLING_KEY, readPupilSampling } from '../commands/pupil-sampling';
export { ANALYSIS_PUPIL_SAMPLING_OPTIONS } from '../commands/pupil-sampling';

export function usePupilSampling(defaultSize: number) {
  const read = () => readPupilSampling() ?? defaultSize;
  const [size, setSize] = useState(read);
  useEffect(() => {
    const refresh = () => setSize(readPupilSampling() ?? defaultSize);
    const onStorage = (event: StorageEvent) => {
      if (event.key === PUPIL_SAMPLING_KEY || event.key === null) refresh();
    };
    window.addEventListener('storage', onStorage);
    window.addEventListener(PUPIL_SAMPLING_KEY, refresh);
    return () => {
      window.removeEventListener('storage', onStorage);
      window.removeEventListener(PUPIL_SAMPLING_KEY, refresh);
    };
  }, [defaultSize]);
  return [size, setSize] as const;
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
