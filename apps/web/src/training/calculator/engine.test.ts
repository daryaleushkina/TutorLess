import { expect, test } from 'vitest';
import { calculatorAnswer, initialCalculator, pressCalculator, type CalculatorState } from './engine';

const press = (state: CalculatorState, sequence: string[]) => sequence.reduce(pressCalculator, state);
const calculate = (sequence: string[]) => press(initialCalculator(), sequence);
// Строка разбирается на клавиши; M+, MR, MC, CE и C — пробелами вокруг: «5 M+ C».
const keys = (expression: string) => expression.split(' ').flatMap((part) => /^(M\+|MR|MC|CE|C)$/.test(part) ? [part] : [...part]);

// Примеры из «GRE Guidelines to Using the On-screen Calculator» (ETS).
for (const [expression, result] of [
  ['4+6.73÷2=', '7.365'], ['(8.4+9.3)÷70=±', '-0.2528571'], ['8.4+9.3=÷70=±', '-0.2528571'],
  ['21×21+54×54=√', '57.939624'], ['15±×15±×15±=', '-3375'], ['6×5280÷3600=', '8.8'], ['1+2×4=', '9'],
] as const) test(`пример ETS ${expression}`, () => expect(calculate(keys(expression)).display).toBe(result));

for (const [expression, result] of [
  ['2+3×4=', '14'], ['(2+3)×4=', '20'], ['((8−2)÷3)+1=', '3'], ['0,1+0,2=', '0.3'], ['0.07×100=', '7'],
  ['10−3−2=', '5'], ['24÷3÷2=', '4'], ['5+×3=', '15'], ['.5+.25=', '0.75'], ['0×9=', '0'], ['2(3+4)=', '14'],
  // Восемь цифр на дисплее: целая часть и дробная делят их между собой.
  ['1÷3=', '0.3333333'], ['2÷3=', '0.6666667'], ['200÷3=', '66.666667'], ['99999999+0=', '99999999'],
  // Округление с переносом разряда и знак отрицательного знаменателя.
  ['59.999999+0.0000009=', '60'], ['1−0.0000001=', '0.9999999'], ['6÷(−4)=', '-1.5'], ['10÷(2−4)=', '-5'],
  // Меньше 0,0000001 — ноль; ровно 0,0000001 и округление вверх до него — видны.
  ['0.0000001÷3=', '0'], ['0.0000001×1=', '0.0000001'], ['0.0000015÷10=', '0.0000002'], ['0−0.0000001÷2=', '0'],
] as const) test(`арифметика ${expression}`, () => expect(calculate(keys(expression)).display).toBe(result));

for (const [expression, result] of [
  // M+ берёт число с дисплея и заканчивает ввод.
  ['40 M+ 9 M+ MR', '49'], ['12 M+ 5+1=', '6'], ['1+(2+3) M+ C MR', '5'], ['9+ M+ C MR', '9'], ['(1+(2+3) M+ C MR', '5'],
  ['5 M+ C 2 M+ C MR', '7'], ['5 M+ C MC MR', '0'],
  // Минус в начале или после скобки — вычитание из нуля.
  ['−(2+3)=', '-5'], ['(−(2+3))=', '-5'], ['2×(−(3))=', '-6'], ['(−3)×2=', '-6'], ['5 M+ C − MR =', '-5'], ['5 M+ C 10+(− MR )=', '5'],
  // √ и ± — к числу на дисплее, в том числе сразу после знака действия.
  ['9√+1=', '4'], ['5±×2=', '-10'], ['(9+7)√=', '4'], ['9+√=', '12'], ['9+±=', '0'], ['5±±', '5'], ['0√', '0'],
  // Корень: полный квадрат точно, иначе хвост не виден на дисплее.
  ['2√×2√=', '2'], ['2√×2√−2=', '0'], ['1÷9=√×3−1=', '0'], ['2√=', '1.4142136'],
  // MR заменяет группу после «)»: 1 + 9.
  ['9 M+ C 1+(2+3) MR =', '10'], ['9+ MR =', '9'],
  ['2+3=4', '4'], ['2+3=×2=', '10'], ['12+34 CE 5=', '17'],
] as const) test(`ввод ${expression}`, () => expect(calculate(keys(expression)).display).toBe(result));

for (const [expression, error] of [
  ['1÷0=', 'division_zero'], ['1±√', 'negative_root'], ['(2+3=', 'parentheses'], ['2+3)', 'parentheses'], ['2+=', 'incomplete'],
  ['10000000×10=', 'overflow'], ['99999999+1=', 'overflow'], ['12345678×9=', 'overflow'], ['99999999±−1=', 'overflow'],
  ['99999999 M+ M+', 'overflow'], ['99999999+0.4=', 'overflow'], ['−99999999−0.4=', 'overflow'],
] as const) {
  test(`ошибка ${expression}: снимает только C`, () => {
    const state = calculate(keys(expression));
    expect(state.error).toBe(error);
    expect(state.display).toBe('');
    for (const key of ['7', '.', '+', 'CE', 'MR', 'M+', 'MC', '√', '=', '(']) expect(pressCalculator(state, key)).toBe(state);
    const clear = pressCalculator(state, 'C');
    expect(clear.error).toBeNull();
    expect(pressCalculator(clear, '7').display).toBe('7');
  });
}

test('результат и ошибка озвучиваются, ввод цифр — нет', () => {
  const typed = calculate(keys('2+3'));
  expect(typed.announcement).toBe(0);
  expect(pressCalculator(typed, '=').announcement).toBe(1);
  expect(calculate(keys('1÷0=')).announcement).toBe(1);
  expect(calculate(keys('9√')).announcement).toBe(1);
});
test('точная дробь сохраняется для следующего действия; в ответ уходит дисплей', () => {
  const third = calculate(keys('1÷3='));
  expect(calculatorAnswer(third)).toBe('0.3333333');
  expect(press(third, keys('×3=')).display).toBe('1');
  expect(calculatorAnswer(calculate(keys('12.')))).toBe('12');
  expect(calculatorAnswer(calculate(keys('0=')))).toBe('0');
  expect(calculatorAnswer(initialCalculator())).toBeUndefined();
  expect(calculatorAnswer(calculate(keys('1÷0=')))).toBeUndefined();
});
test('ввод — до 8 цифр, повтор разделителя, ведущие и конечные нули', () => {
  expect(calculate(keys('123456789')).display).toBe('12345678');
  expect(calculate(keys('0.12345678')).display).toBe('0.1234567');
  expect(calculate(keys('1234567.89')).display).toBe('1234567.8');
  expect(calculate(keys('00123.4500.')).display).toBe('123.4500');
  expect(calculate(keys('00123.4500.=')).display).toBe('123.45');
  expect(calculate(keys('5±2=')).display).toBe('-52');
  // У нуля знака нет.
  expect(calculate(keys('0±')).display).toBe('0');
  expect(calculate(keys('0.0±')).display).toBe('0.0');
  expect(calculatorAnswer(calculate(keys('0±')))).toBe('0');
});
test('пустые действия, клавиатурные операторы, очистка результата и группы', () => {
  expect(calculate(['=', 'M+', '+', 'x']).display).toBe('');
  expect(calculate(['±', '±', '√']).display).toBe('0');
  expect(calculate(keys('-5*2/4=')).display).toBe('-2.5');
  expect(calculate(keys('2+3= CE')).display).toBe('');
  expect(calculate(keys('(2+3) CE 4=')).display).toBe('4');
  expect(calculate(keys('(2+3)±=')).display).toBe('-5');
  expect(calculate(keys('(2+3)4=')).display).toBe('20');
  expect(calculate(keys('2=+3==')).display).toBe('5');
  expect(calculate(keys('2=(3+4)=')).display).toBe('7');
  expect(calculate(keys('2+3= MR')).display).toBe('0');
  expect(calculate(['MR', '±', '=', '±']).display).toBe('0');
});
test('выражение ограничено, скобки проверяются', () => {
  expect(calculate(Array<string>(257).fill('(')).error).toBe('overflow');
  expect(calculate(keys('1+()=')).error).toBe('parentheses');
  expect(calculate(keys('1+(2+=')).error).toBe('incomplete');
});
