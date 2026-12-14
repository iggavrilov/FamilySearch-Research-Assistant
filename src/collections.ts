import { normalize } from './research.ts';

const entries = [
  { id: '1943763', kind: 'collection', title: 'Moldova, Church Books, 1811–1936', from: 1811, to: 1936,
    priority: /метр|православ|крещ|брак|рожд|смерт|birth|bapt|death|marri/u,
    coverage: 'Метрические книги Бессарабии. Просмотр изображений по местности и годам.',
    reference: 'https://www.familysearch.org/en/search/collection/1943763' },
  { id: '771676', kind: 'catalog', title: 'Еврейские метрические книги Кишинёва', from: 1829, to: 1915,
    priority: /евре|иуде|jew|hebr/u, coverage: 'Рождения, браки, разводы и смерти. Указатель JewishGen связывает книги с каталогом. Условия просмотра проверяйте в Edge.',
    reference: 'https://kehilalinks.jewishgen.org/chisinau/RES_records.asp' },
  { id: '1985804', kind: 'collection', title: 'Moldova, Poll Tax Census (Revision Lists) and Census Lists, 1796–1917', from: 1796, to: 1917,
    priority: /ревиз|перепис|посеме|census|revision/u, coverage: 'Ревизские сказки и другие именные списки. Просмотр по историческому населённому пункту.',
    reference: 'https://www.familysearch.org/en/search/collection/1985804' },
];

export function collections(place: string, event: string, religion: string, from?: number, to?: number) {
  if (!/бессараб|bessarab|basarab|молдов|молдав|moldov|кишин|chi[sș]in|kishin|тираспол|tiraspol|бельц|beltsy|balti|орге|orhei|бендер|bender|tighina|аккерман|akkerman|сорок|soroca/u.test(normalize(place))) return [];
  const eventTopic = normalize(event);
  const religionTopic = normalize(religion);
  const relevance = (item: typeof entries[number]) => 2 * Number(item.priority.test(eventTopic)) + Number(item.priority.test(religionTopic));
  const kishinev = /кишин|chisin|kishin|бессараб|bessarab|basarab|молдов|молдав|moldov/u.test(normalize(place));
  return entries.filter(item => (!from || item.to >= from) && (!to || item.from <= to) &&
    (item.id !== '771676' || kishinev))
    .sort((a, b) => relevance(b) - relevance(a))
    .map(({ priority, ...item }) => ({ ...item, url: 'https://www.familysearch.org/en/search/' + item.kind + '/' + item.id }));
}
