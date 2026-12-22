import { z } from 'zod';

// Decimal literals are strings at the boundary. JSON.parse must not round
// high-precision input before the exact predicates see it.
const numberText=z.string().trim().min(1).max(96);
const label=z.string().min(1).max(4096);
const count=z.int().min(1).max(50000);
const source=z.discriminatedUnion('kind',[
  z.strictObject({kind:z.literal('table')}),
  z.strictObject({kind:z.literal('list'),values:z.array(numberText).min(1).max(50000)}),
  z.strictObject({kind:z.literal('linear'),start:numberText,step:numberText,count}),
  z.strictObject({kind:z.literal('geometric'),start:numberText,ratio:numberText,count}),
  z.strictObject({kind:z.literal('preferred'),series:z.enum(['R5','R10','R20','R40']),
    first:z.int().min(-24).max(24),last:z.int().min(-24).max(24)}),
  z.strictObject({kind:z.literal('digits')}),
  z.strictObject({kind:z.literal('formula'),expression:z.string().trim().min(1).max(1024),count:count.optional()}),
]);
const variable=z.strictObject({
  column:label,name:z.string().regex(/^[A-Za-z][A-Za-z0-9_]{0,31}$/),source,
  min:numberText.optional(),max:numberText.optional(),step:numberText.optional(),origin:numberText.optional(),
  digits:z.array(z.int().min(1).max(64)).min(1).max(64).optional(),
  places:z.array(z.int().min(0).max(32)).min(1).max(33).optional(),
  allowed:z.string().regex(/^[0-9]{1,10}$/).optional(),
  sign:z.enum(['any','positive','negative','nonnegative','nonpositive']).optional(),
  reference:numberText.optional(),metric:z.enum(['value','curvature']).optional(),
  scale:numberText.optional(),weight:numberText.optional(),
});
export const candidateRules=z.strictObject({
  variables:z.array(variable).min(1).max(64),
  base:z.enum(['current','all']).optional(),mode:z.enum(['append','replace']).optional(),
  counts:z.array(z.int().min(0).max(4096).nullable()).length(10).optional(),
  totalDigits:z.int().min(1).max(4096).optional(),
  constraints:z.array(z.string().trim().min(1).max(1024)).max(64).optional(),
  limit:z.int().min(1).max(4096).optional(),maxNodes:z.int().min(1).max(5000000).optional(),
});
export const generateRequest=z.strictObject({
  id:label,rules:candidateRules.optional(),previewOnly:z.boolean().optional(),acceptPartial:z.boolean().optional(),
});
export type CandidateRules=z.infer<typeof candidateRules>;
export type CandidateVariable=z.infer<typeof variable>;
export type CandidateSource=z.infer<typeof source>;
export type RuleEdit=z.infer<typeof generateRequest>;
export function parseCandidateRules(input:unknown) {
  const check=candidateRules.safeParse(input);
  if (!check.success) {
    const issue=check.error.issues[0];
    throw Error('候補の生成条件 / Generation settings · '+issue.path.join('.')+' · '+issue.message);
  }
  return check.data;
}
