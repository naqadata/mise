export type MethodStep = { id: string; text: string; content?: unknown[]; timerSuggestions?: { id: string; label: string; seconds: number }[]; duration?: { display: string }; temperatures?: { display: string }[] };
export type MethodGroup<T> = { name?: string; items: T[] };
export type InstructionGroup = { name?: string; steps: MethodStep[] };
export type RecipeMethod = { id: string; name: string; ingredientGroups?: MethodGroup<unknown>[]; instructionGroups: InstructionGroup[]; equipment?: string[]; times?: Record<string, { display: string }> };
export type RecipeWithMethods = { ingredientGroups: MethodGroup<unknown>[]; instructionGroups?: InstructionGroup[]; instructionSequence?: ({ kind: 'shared'; groups: InstructionGroup[] } | { kind: 'method'; methods: RecipeMethod[] })[]; defaultMethodId?: string; equipment?: string[]; times?: Record<string, { display: string }>; [key: string]: unknown };

export function recipeMethods(recipe: RecipeWithMethods): RecipeMethod[] {
  return recipe.instructionSequence?.find((block) => block.kind === 'method')?.methods ?? [];
}

export function projectRecipeMethod<T extends RecipeWithMethods>(recipe: T, methodId = recipe.defaultMethodId): T & { ingredientGroups: T['ingredientGroups']; instructionGroups: InstructionGroup[]; equipment?: string[]; methodTimes?: Record<string, { display: string }>; selectedMethod?: { id: string; name: string } } {
  const methods = recipeMethods(recipe);
  if (!methods.length || !recipe.instructionSequence) return { ...recipe, instructionGroups: recipe.instructionGroups ?? [] };
  const method = methods.find((item) => item.id === methodId);
  if (!method) throw new Error('Selected cooking method is unavailable. Choose another method.');
  const instructionGroups: InstructionGroup[] = [];
  for (const block of recipe.instructionSequence) instructionGroups.push(...(block.kind === 'shared' ? block.groups : block.methods.find((item) => item.id === method.id)!.instructionGroups));
  const equipment: string[] = [];
  const seen = new Set<string>();
  for (const label of [...(recipe.equipment ?? []), ...(method.equipment ?? [])]) {
    const key = label.trim().replace(/\s+/g, ' ').toLocaleLowerCase();
    if (!seen.has(key)) { seen.add(key); equipment.push(label); }
  }
  return { ...recipe, ingredientGroups: [...recipe.ingredientGroups, ...(method.ingredientGroups ?? [])], instructionGroups, equipment, methodTimes: method.times, selectedMethod: { id: method.id, name: method.name } };
}
