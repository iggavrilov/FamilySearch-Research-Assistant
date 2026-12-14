import { collections } from './collections.ts';

const placeGroups = [
  ['Кишинёв', 'Кишинев', 'Кишиневъ', 'Chișinău', 'Chisinau', 'Kishinev', 'Кишинів'],
  ['Бессарабия', 'Бессарабская губерния', 'Бессарабія', 'Basarabia', 'Bessarabia'],
  ['Молдова', 'Republica Moldova', 'Moldova', 'Молдавия'],
  ['Бельцы', 'Бѣльцы', 'Bălți', 'Balti', 'Beltsy'],
  ['Оргеев', 'Оргѣевъ', 'Orhei', 'Orgeyev'],
  ['Бендеры', 'Bender', 'Tighina', 'Тигина'],
  ['Тирасполь', 'Tiraspol', 'Тираспіль'],
  ['Приднестровье', 'Transnistria', 'Придністров’я'],
  ['Украина', 'Україна', 'Ukraine', 'Ucraina'],
  ['Румыния', 'România', 'Romania', 'Румынія'],
  ['Российская империя', 'Россійская имперія', 'Russian Empire', 'Imperiul Rus'],
];
const nameGroups = [
  ['Иван', 'Іоаннъ', 'Иоанн', 'Ion', 'Ioan', 'Ivan', 'Іван'],
  ['Мария', 'Марія', 'Maria', 'Mariya'],
  ['Георгий', 'Георгій', 'Егор', 'Gheorghe', 'Georgiy'],
  ['Николай', 'Nicolae', 'Nikolai', 'Микола'],
  ['Пётр', 'Петр', 'Петръ', 'Petru', 'Pyotr', 'Петро'],
  ['Александр', 'Александръ', 'Alexandru', 'Alexander', 'Олександр'],
];
const latin = Object.fromEntries([...('абвгдежзийклмнопрстуфхцчшщъыьэюя')].map((letter, i) =>
  [letter, 'a b v g d e zh z i y k l m n o p r s t u f kh ts ch sh shch ~ y ~ e yu ya'.split(' ')[i].replace('~', '')]));

export function normalize(value: string) {
  return value.toLowerCase().replace(/ѣ/g, 'е').replace(/і/g, 'и').replace(/ѳ/g, 'ф').replace(/(\p{L})ъ(?!\p{L})/gu, '$1')
    .normalize('NFD').replace(/\p{M}/gu, '').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
}
function variants(value: string, groups: string[][], aliases: string[] = []) {
  const found = groups.find(group => group.some(item => normalize(item) === normalize(value))) ?? [];
  const translit = Array.from(normalize(value), char => latin[char] ?? char).join('');
  return [...new Set([value, ...aliases, ...found, ...(value && translit !== normalize(value) ? [translit] : [])].filter(Boolean))];
}
function assignment(value: unknown, label: string, limit = 400) {
  if (value === undefined) return '';
  if (typeof value !== 'string' || value.length > limit) throw new Error('Проверьте поле ' + label);
  return value.trim();
}
function aliases(value: unknown, label: string) {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > 20) throw new Error('Нужен массив вариантов для ' + label);
  return value.map(item => assignment(item, label));
}
function year(value: unknown, label: string) {
  if (value === undefined) return undefined;
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 1 || value > 9999) throw new Error('Некорректный год ' + label);
  return value;
}
export function criteria(value: any) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Критерии должны быть объектом');
  const result = {
    query: assignment(value.query, 'query', 4000),
    given: assignment(value.given, 'given'), surname: assignment(value.surname, 'surname'),
    patronymic: assignment(value.patronymic, 'patronymic'), place: assignment(value.place, 'place'),
    religion: assignment(value.religion, 'religion'), event: assignment(value.event, 'event'),
    father: assignment(value.father, 'father'), mother: assignment(value.mother, 'mother'),
    relatives: aliases(value.relatives, 'relatives'),
    birthYear: year(value.birthYear, 'birthYear'), from: year(value.from, 'from'), to: year(value.to, 'to'),
    givenAliases: aliases(value.givenAliases, 'givenAliases'), surnameAliases: aliases(value.surnameAliases, 'surnameAliases'),
    placeAliases: aliases(value.placeAliases, 'placeAliases'),
  };
  if (!result.query && !result.given && !result.surname && !result.place) throw new Error('Укажите запрос, имя или место');
  if (result.from && result.to && result.from > result.to) throw new Error('Начальный год позже конечного');
  return result;
}
export const routes = {
  records: { url: 'https://www.familysearch.org/en/search/', instruction: 'Внесите варианты ФИО. В дополнительных полях укажите событие, место, даты и родителей или супруга.' },
  catalog: { url: 'https://www.familysearch.org/en/search/catalog', instruction: 'Поочерёдно проверьте населённый пункт, приход и историческую юрисдикцию. Ищите метрические книги, исповедные ведомости и переписи. Сохраните взглянутые единицы хранения и DGS.' },
  images: { url: 'https://www.familysearch.org/en/records/images', instruction: 'Отфильтруйте место, годы и тип события. Просмотрите изображения нужной книги и отметьте диапазон просмотренных листов.' },
  fulltext: { url: 'https://www.familysearch.org/en/search/full-text', instruction: 'Вводите варианты имени, места и диапазона лет. При известном DGS ограничьте поиск группой изображений.' },
  tree: { url: 'https://www.familysearch.org/en/search/tree/name', instruction: 'Сверьте ФИО, жизненные события и родственников. Проверьте источники профиля по оригиналам.' },
} as const;
export type Route = keyof typeof routes;
export function plan(value: unknown) {
  const input = criteria(value);
  const conventionalSurname = /[бвгджзклмнпрстфхцчшщ]$/iu.test(input.surname) ? [input.surname + 'ъ'] : [];
  return {
    input, given: variants(input.given, nameGroups, input.givenAliases),
    surname: variants(input.surname, [], [...input.surnameAliases, ...conventionalSurname]),
    place: variants(input.place, placeGroups, input.placeAliases), routes,
    collections: collections([input.place, ...input.placeAliases].join(' '), input.event, input.religion, input.from, input.to),
  };
}
export function citation(value: any) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Ожидается объект источника');
  const fields = ['title', 'url', 'originalUrl', 'collection', 'film', 'dgs', 'page', 'image', 'citation',
    'given', 'surname', 'patronymic', 'place', 'religion', 'event', 'father', 'mother', 'note'] as const;
  const fieldsOnly = Object.fromEntries(fields.map(key => [key, assignment(value[key], key, 2000)])) as Record<typeof fields[number], string>;
  for (const key of ['url', 'originalUrl'] as const) {
    if (!fieldsOnly[key]) continue;
    const link = new URL(fieldsOnly[key]);
    if (link.protocol !== 'https:' || link.username || link.password) throw new Error('Требуется HTTPS-ссылка без учётных данных');
    for (const parameter of link.searchParams.keys()) {
      if (/token|password|session|secret|^code$/i.test(parameter)) throw new Error('Удалите параметры авторизации из ссылки');
    }
    fieldsOnly[key] = link.href;
  }
  if (!fieldsOnly.title) throw new Error('Укажите title источника');
  if (!fieldsOnly.url && !fieldsOnly.originalUrl && !fieldsOnly.citation && !fieldsOnly.dgs && !fieldsOnly.film) {
    throw new Error('Укажите ссылку, архивную ссылку, DGS или номер плёнки');
  }
  return { ...fieldsOnly, birthYear: year(value.birthYear, 'birthYear'), eventYear: year(value.eventYear, 'eventYear'),
    relatives: aliases(value.relatives, 'relatives') };
}
export type Citation = ReturnType<typeof citation>;
export function score(input: unknown, record: Citation) {
  const p = plan(input);
  const reasons: { field: string; points: number; match: boolean }[] = [];
  const compare = (field: string, weight: number, match: boolean) => reasons.push({ field, points: match ? weight : -weight, match });
  const check = (field: string, candidates: string[], actual: string, weight: number) => {
    if (candidates.some(Boolean) && actual) compare(field, weight, candidates.some(val => normalize(val) === normalize(actual)));
  };
  check('имя', p.given, record.given, 15);
  check('фамилия', p.surname, record.surname, 20);
  check('отчество', [p.input.patronymic], record.patronymic, 8);
  check('место', p.place, record.place, 15);
  check('вероисповедание', [p.input.religion], record.religion, 5);
  check('отец', [p.input.father], record.father, 12);
  check('мать', [p.input.mother], record.mother, 12);
  check('тип события', [p.input.event], record.event, 5);
  if (p.input.relatives.length && record.relatives.length) {
    const actual = record.relatives.map(normalize);
    compare('другие родственники', 8, p.input.relatives.some(relative => actual.includes(normalize(relative))));
  }
  if (p.input.birthYear && record.birthYear) compare('год рождения', 20, p.input.birthYear === record.birthYear);
  if ((p.input.from || p.input.to) && record.eventYear) {
    compare('год события', 10, record.eventYear >= (p.input.from ?? 1) && record.eventYear <= (p.input.to ?? 9999));
  }
  const points = Math.min(100, Math.max(0, reasons.reduce((sum, reason) => sum + reason.points, 0)));
  return { points, level: points >= 70 && reasons.every(reason => reason.match) ? 'сильный кандидат' :
    points >= 35 ? 'возможное совпадение' : 'мало подтверждений', reasons };
}
