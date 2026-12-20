import { requirementWasm, usedRequirementKernel } from '../../rust-wasm/ts/requirement-kernels.ts';

// A clipped field is absent, even though Number(null) would be zero.
const sampleNumber = (value: unknown) => value == null ? NaN : Number(value);

/** Use Rust's scalar reduction only when the complete, unmodified fan was
 * available. A diagram and a recovered trace need their actual samples. */
export function distortionAtMaxField(
  response: Pick<import('../../src/shared/contracts/optics').NativeDistortionResponse,
    'fieldValues' | 'distortionPercent' | 'distortionEndpoint' | 'meta'>,
  fieldSamples: number[],
  diagram?: Array<{x:number;y:number}>,
) {
  const endpoint = response?.distortionEndpoint;
  if (!diagram && endpoint?.length === 2 && endpoint.every(Number.isFinite)) {
    usedRequirementKernel('distortion_shift');
    usedRequirementKernel('DIST');
    return {maxResolvedField: endpoint[0], distortionPercent: endpoint[1]};
  }
  const responseFields = Array.isArray(response?.fieldValues) ? response.fieldValues : fieldSamples;
  const correctedData = applyDistortionHorizontalOffset([{
    fieldValues: responseFields,
    distortionPercent: Array.isArray(response?.distortionPercent) ? response.distortionPercent : [],
    meta: response?.meta || {}
  }])[0];
  const responseValues = Array.isArray(correctedData?.distortionPercent)
    ? correctedData.distortionPercent
    : [];
  const run = requirementWasm()?.requirement_endpoints;
  const samples = run ? new Float64Array(2 * Math.min(responseFields.length, responseValues.length)) : null;
  let maxFieldIndex = -1;
  let maxResolvedField = Number.NEGATIVE_INFINITY;
  for (let index = 0; index < Math.min(responseFields.length, responseValues.length); index++) {
    const responseField = Number(responseFields[index]);
    const responseValue = responseValues[index] == null ? NaN : Number(responseValues[index]);
    diagram?.push({x:responseField,y:responseValue});
    if (samples) {
      samples[2*index] = responseField;
      samples[2*index+1] = responseValue;
      continue;
    }
    if (!Number.isFinite(responseField) || !Number.isFinite(responseValue)) continue;
    if (responseField >= maxResolvedField) {
      maxResolvedField = responseField;
      maxFieldIndex = index;
    }
  }
  const edge = run && samples ? run(samples,1) : null;
  if (edge?.length === 2) {
    usedRequirementKernel('DIST');
    maxResolvedField = edge[0];
  }
  const distortionPercent = edge ? edge[1] : maxFieldIndex >= 0 ? Number(responseValues[maxFieldIndex]) : Number.NaN;
  return {maxResolvedField, distortionPercent};
}

export function applyDistortionHorizontalOffset(dataList: any[]): any[] {
  return (Array.isArray(dataList) ? dataList : []).map((data) => {
    const distortionValues = Array.isArray(data?.distortionPercent) ? data.distortionPercent : [];
    const fieldValues = Array.isArray(data?.fieldValues) ? data.fieldValues : [];
    const count = Math.min(distortionValues.length, fieldValues.length);
    if (count <= 0) return data;

    const correct=requirementWasm()?.requirement_distortion_shift;
    if (correct && count===distortionValues.length) {
      const pairs=new Float64Array(2*count);
      for(let i=0;i<count;i++) {
        pairs[2*i]=sampleNumber(fieldValues[i]);
        pairs[2*i+1]=sampleNumber(distortionValues[i]);
      }
      const q=correct(pairs);
      if (q.length===6+count) {
        usedRequirementKernel('distortion_shift');
        const valid=(v:number)=>Number.isFinite(v)?v:null;
        return {
          ...data, fieldValues, distortionPercent:Array.from(q.subarray(6),valid),
          meta:{
            ...(data?.meta||{}),
            distortionHorizontalOffsetPercent:q[0],distortionHorizontalOffsetResidualPercent:q[1],
            distortionOffsetBasis:'line-through-two-smallest-positive-ih-to-ih0',
            distortionOffsetPoint1IH:q[2],distortionOffsetPoint1DistPercent:q[3],
            distortionOffsetPoint2IH:valid(q[4]),distortionOffsetPoint2DistPercent:valid(q[5]),
            ih0ForcedZeroAfterOffset:true,
          },
        };
      }
      return data;
    }
    const finitePairs: Array<{ field: number; distortion: number }> = [];
    for (let index = 0; index < count; index++) {
      const field = sampleNumber(fieldValues[index]);
      const distortion = sampleNumber(distortionValues[index]);
      if (!Number.isFinite(field) || !Number.isFinite(distortion)) continue;
      finitePairs.push({ field, distortion });
    }
    if (finitePairs.length === 0) return data;

    finitePairs.sort((left, right) => left.field - right.field);
    const positivePairs = finitePairs.filter((pair) => pair.field > 1e-12);
    const first = positivePairs[0] || null;
    const second = positivePairs[1] || null;

    let offset: number | null = null;
    if (first && second) {
      const fieldDelta = second.field - first.field;
      offset = Math.abs(fieldDelta) > 1e-15
        ? first.distortion + ((0 - first.field) * (second.distortion - first.distortion)) / fieldDelta
        : first.distortion;
    } else if (first) {
      offset = first.distortion;
    }
    if (!Number.isFinite(offset)) return data;

    const shiftedValues = distortionValues.map((rawValue: any) => {
      const value = sampleNumber(rawValue);
      return Number.isFinite(value) ? value - Number(offset) : null;
    });

    const shiftedPairs = [] as Array<{ field: number; distortion: number }>;
    for (let index = 0; index < count; index++) {
      const field = sampleNumber(fieldValues[index]);
      const distortion = sampleNumber(shiftedValues[index]);
      if (!Number.isFinite(field) || !Number.isFinite(distortion) || field <= 1e-12) continue;
      shiftedPairs.push({ field, distortion });
    }
    shiftedPairs.sort((left, right) => left.field - right.field);

    const shiftedFirst = shiftedPairs[0] || null;
    const shiftedSecond = shiftedPairs[1] || null;
    let residualIntercept = 0;
    if (shiftedFirst && shiftedSecond) {
      const fieldDelta = shiftedSecond.field - shiftedFirst.field;
      residualIntercept = Math.abs(fieldDelta) > 1e-15
        ? shiftedFirst.distortion
          + ((0 - shiftedFirst.field) * (shiftedSecond.distortion - shiftedFirst.distortion)) / fieldDelta
        : shiftedFirst.distortion;
    } else if (shiftedFirst) {
      residualIntercept = shiftedFirst.distortion;
    }
    if (!Number.isFinite(residualIntercept)) residualIntercept = 0;

    const correctedValues = shiftedValues.map((rawValue: any, index: number) => {
      const field = sampleNumber(fieldValues[index]);
      if (rawValue != null && Number.isFinite(field) && Math.abs(field) <= 1e-12) return 0;
      const value = sampleNumber(rawValue);
      return Number.isFinite(value) ? value - residualIntercept : null;
    });

    return {
      ...data,
      distortionPercent: correctedValues,
      fieldValues,
      meta: {
        ...(data?.meta || {}),
        distortionHorizontalOffsetPercent: offset,
        distortionHorizontalOffsetResidualPercent: residualIntercept,
        distortionOffsetBasis: 'line-through-two-smallest-positive-ih-to-ih0',
        distortionOffsetPoint1IH: first?.field ?? null,
        distortionOffsetPoint1DistPercent: first?.distortion ?? null,
        distortionOffsetPoint2IH: second?.field ?? null,
        distortionOffsetPoint2DistPercent: second?.distortion ?? null,
        ih0ForcedZeroAfterOffset: true,
      },
    };
  });
}