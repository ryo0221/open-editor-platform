import {
  CalculationError,
  decimal,
  decimalType,
  expressionType,
  identifier,
  record,
  type Expression,
  type ScalarEnvironment,
} from '@editor-platform/calculation-core';
import { kpiLimits, type KpiDefinition } from './model';

export function compileKpiExpression(
  input: unknown,
  definitions: ReadonlyMap<string, KpiDefinition>,
) {
  const fields: ScalarEnvironment['fields'] = Object.create(null);
  const dependencies = new Set<string>();
  const units = new Set<string>();
  let nodes = 0;

  function visit(input: unknown, depth: number): { scalar: Expression; meaning: string } {
    if (++nodes > kpiLimits.expressionNodes || depth > kpiLimits.expressionDepth)
      throw new CalculationError('expression-limit');
    const op = (input as { op?: unknown } | null)?.op;
    if (op === 'literal') {
      const { unit, meaning, decimal: value } = record(input, ['op', 'unit', 'meaning', 'decimal']);
      identifier(unit);
      units.add(unit);
      identifier(meaning);
      if (typeof value !== 'string') throw new CalculationError('invalid-decimal');
      decimal(value);
      return { scalar: { op, type: decimalType(unit), value }, meaning };
    }
    if (op === 'ref') {
      const { definitionId } = record(input, ['op', 'definitionId']);
      identifier(definitionId);
      const definition = definitions.get(definitionId);
      if (!definition) throw new CalculationError('missing-definition', definitionId);
      dependencies.add(definitionId);
      fields[definitionId] = decimalType(definition.unit);
      return {
        scalar: { op: 'field', id: definitionId },
        meaning: definition.meaning,
      };
    }
    if (op !== 'add' && op !== 'subtract' && op !== 'multiply' && op !== 'divide')
      throw new CalculationError('unknown-operation');
    const { left, right, operandMeanings, meaning } = record(input, [
      'op',
      'left',
      'right',
      'operandMeanings',
      'meaning',
    ]);
    identifier(meaning);
    const a = visit(left, depth + 1);
    const b = visit(right, depth + 1);
    if (
      !Array.isArray(operandMeanings) ||
      operandMeanings.length !== 2 ||
      operandMeanings[0] !== a.meaning ||
      operandMeanings[1] !== b.meaning
    )
      throw new CalculationError('operand-meaning-mismatch');
    return {
      scalar:
        op === 'divide'
          ? {
              op,
              left: a.scalar,
              right: b.scalar,
              scale: 8,
              rounding: 'half-even',
            }
          : { op, left: a.scalar, right: b.scalar },
      meaning,
    };
  }

  const { scalar, meaning } = visit(input, 1);
  const environment = { fields, parameters: {} };
  const type = expressionType(scalar, environment);
  if (type.kind !== 'decimal') throw new CalculationError('invalid-formula-type');
  return { scalar, environment, unit: type.unit, meaning, dependencies, units };
}
