import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  addCents,
  sumCents,
  allocateCents,
  splitByRule,
  parseBRLToCents,
  tryParseBRLToCents,
  formatBRL,
  formatBps,
  formatDecimal,
  centsToDecimalString,
  multiplyByBps,
  ratioBps,
  variationBps,
  roundToStep,
  divRound,
  Rounding,
  MoneyError,
} from '../public/assets/js/finance-math.js';

test('valores monetários precisam ser inteiros em centavos', () => {
  assert.equal(addCents(437047, 1), 437048);
  assert.throws(() => addCents(0.1, 0.2), MoneyError);
  assert.throws(() => sumCents([100, 10.5]), MoneyError);
  assert.throws(() => addCents(Number.MAX_SAFE_INTEGER, 1), /faixa segura/);
});

test('a soma clássica 0,1 + 0,2 é exata em centavos', () => {
  assert.equal(sumCents([10, 20]), 30);
  assert.equal(formatBRL(sumCents([10, 20])), formatBRL(30));
});

test('rateio pelo maior resto nunca perde nem cria centavos', () => {
  assert.deepEqual(allocateCents(10001, [1, 1]), [5001, 5000]);
  assert.deepEqual(allocateCents(100, [1, 1, 1]), [34, 33, 33]);
  assert.deepEqual(allocateCents(-10, [1, 1, 1]), [-4, -3, -3]);
  assert.deepEqual(allocateCents(100000, [6000, 4000]), [60000, 40000]);
  for (let total = 0; total < 2000; total += 7) {
    const parts = allocateCents(total, [7208, 5250]);
    assert.equal(parts[0] + parts[1], total, `total ${total}`);
  }
  assert.throws(() => allocateCents(100, [0, 0]), MoneyError);
  assert.throws(() => allocateCents(100, [1.5, 1]), MoneyError);
});

test('regras de divisão do casal', () => {
  const members = ['usr_marina', 'usr_lucas'];
  assert.deepEqual(splitByRule(10001, { type: 'equal' }, members), [
    { user_id: 'usr_lucas', cents: 5001, bps: 5000 },
    { user_id: 'usr_marina', cents: 5000, bps: 5000 },
  ]);
  const ratio = splitByRule(284000, { type: 'income_ratio', weights_bps: { usr_lucas: 6000, usr_marina: 4000 } }, members);
  assert.deepEqual(ratio.map((s) => s.cents), [170400, 113600]);
  const owner = splitByRule(720800, { type: 'owner', user_id: 'usr_lucas' }, members);
  assert.deepEqual(owner.map((s) => s.cents), [720800, 0]);
  assert.throws(() => splitByRule(100, { type: 'custom', weights_bps: { usr_lucas: 7000, usr_marina: 2000 } }, members), /100%/);
  assert.throws(() => splitByRule(100, { type: 'owner', user_id: 'usr_ana' }, members), MoneyError);
  assert.throws(() => splitByRule(100, { type: 'desconhecida' }, members), MoneyError);
});

test('conversão de texto pt-BR para centavos sem float', () => {
  const cases = {
    '1.234,56': 123456,
    'R$ 1.234,5': 123450,
    '-12,30': -1230,
    '(12,30)': -1230,
    '12.5': 1250,
    '1.234': 123400,
    '1.234.567,89': 123456789,
    ',5': 50,
    '0,00': 0,
    'R$ -7,00': -700,
    '4370,47': 437047,
  };
  for (const [input, expected] of Object.entries(cases)) assert.equal(parseBRLToCents(input), expected, input);
  for (const invalid of ['1,234', 'abc', '1.23.4', '', '1,2,3', '12,3a']) {
    assert.equal(tryParseBRLToCents(invalid).ok, false, invalid);
  }
  assert.throws(() => parseBRLToCents(12.5), MoneyError);
});

test('formatação só na camada de exibição (Intl, sem float)', () => {
  assert.equal(centsToDecimalString(437047), '4370.47');
  assert.equal(centsToDecimalString(-5), '-0.05');
  assert.equal(formatBRL(437047).replace(/\s/g, ' '), 'R$ 4.370,47');
  assert.equal(formatBRL(-5).replace(/\s/g, ' '), '-R$ 0,05');
  assert.equal(formatDecimal(284000), '2.840,00');
  assert.equal(formatBps(-183), '-1,8%');
  assert.equal(formatBps(185, { signDisplay: 'exceptZero' }), '+1,9%');
  assert.equal(formatBps(null), '—');
});

test('taxas, razões e variações em basis points', () => {
  assert.equal(multiplyByBps(680000, 10600), 720800);
  assert.equal(multiplyByBps(5, 5000), 2); // 2,5 -> 2 (meio para o par)
  assert.equal(multiplyByBps(15, 5000), 8); // 7,5 -> 8 (meio para o par)
  assert.equal(multiplyByBps(5, 5000, Rounding.HALF_UP), 3);
  assert.equal(ratioBps(1, 3), 3333);
  assert.equal(ratioBps(1, 0), null);
  // Despesa (negativa) acima da meta é desvio desfavorável (negativo)
  assert.equal(variationBps(-900000, -850000), -588);
  assert.equal(variationBps(100, 0), null);
  assert.equal(roundToStep(160499, 1000), 160000);
  assert.equal(divRound(-7n, 2n, Rounding.HALF_EVEN), -4n);
});
