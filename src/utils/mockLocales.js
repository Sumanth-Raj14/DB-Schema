/**
 * mockLocales.js — names and cities for test data in the interface languages.
 *
 * English stays in mockGen.js. These are data, not interface text: they are
 * written in their own script and never translated. `full` is only there where
 * a name is not simply "First Last".
 */
const list = (s) => s.split(',');

export const LOCALES = {
  de: {
    first: list('Anna,Ben,Clara,David,Emma,Felix,Greta,Hannah,Jonas,Katharina,Leon,Lena,Lukas,Marie,Maximilian,Mia,Paul,Sophie,Tim,Jürgen'),
    last: list('Müller,Schmidt,Schneider,Fischer,Weber,Meyer,Wagner,Becker,Schulz,Hoffmann,Schäfer,Koch,Bauer,Richter,Klein,Wolf,Schröder,Neumann,Braun,Zimmermann'),
    city: list('Berlin,Hamburg,München,Köln,Frankfurt am Main,Stuttgart,Düsseldorf,Leipzig,Dresden,Hannover,Nürnberg,Bremen,Wien,Zürich,Freiburg'),
  },
  es: {
    first: list('Lucía,Sofía,Martina,María,Paula,Julia,Valeria,Carmen,Elena,Isabel,Hugo,Mateo,Martín,Lucas,Daniel,Alejandro,Pablo,Javier,Diego,Carlos'),
    last: list('García,Rodríguez,González,Fernández,López,Martínez,Sánchez,Pérez,Gómez,Martín,Jiménez,Ruiz,Hernández,Díaz,Moreno,Muñoz,Álvarez,Romero,Alonso,Gutiérrez'),
    city: list('Madrid,Barcelona,Valencia,Sevilla,Zaragoza,Málaga,Murcia,Bilbao,Alicante,Córdoba,Granada,Valladolid,Ciudad de México,Buenos Aires,Bogotá'),
  },
  fr: {
    first: list('Emma,Louise,Alice,Chloé,Léa,Manon,Camille,Inès,Juliette,Zoé,Gabriel,Léo,Raphaël,Louis,Arthur,Jules,Hugo,Adam,Théo,Noé'),
    last: list('Martin,Bernard,Dubois,Thomas,Robert,Richard,Petit,Durand,Leroy,Moreau,Simon,Laurent,Lefèvre,Michel,Garcia,David,Bertrand,Roux,Fontaine,Girard'),
    city: list('Paris,Marseille,Lyon,Toulouse,Nice,Nantes,Montpellier,Strasbourg,Bordeaux,Lille,Rennes,Grenoble,Dijon,Bruxelles,Genève'),
  },
  it: {
    first: list('Sofia,Giulia,Aurora,Alice,Ginevra,Emma,Giorgia,Chiara,Francesca,Martina,Leonardo,Francesco,Alessandro,Lorenzo,Mattia,Andrea,Gabriele,Riccardo,Matteo,Niccolò'),
    last: list('Rossi,Russo,Ferrari,Esposito,Bianchi,Romano,Colombo,Ricci,Marino,Greco,Bruno,Gallo,Conti,De Luca,Mancini,Costa,Giordano,Rizzo,Lombardi,Moretti'),
    city: list('Roma,Milano,Napoli,Torino,Palermo,Genova,Bologna,Firenze,Bari,Catania,Venezia,Verona,Padova,Trieste,Perugia'),
  },
  ja: {
    first: list('陽子,美咲,結衣,葵,陽菜,さくら,凛,花子,直子,恵,蓮,陽翔,大翔,湊,悠真,健太,翔太,太郎,拓也,大輔'),
    last: list('佐藤,鈴木,高橋,田中,伊藤,渡辺,山本,中村,小林,加藤,吉田,山田,佐々木,山口,松本,井上,木村,林,斎藤,清水'),
    city: list('東京,横浜,大阪,名古屋,札幌,福岡,川崎,神戸,京都,仙台,広島,千葉,新潟,静岡,金沢'),
    full: (first, last) => `${last} ${first}`,
  },
  ko: {
    first: list('서연,서윤,지우,하은,하윤,민서,지유,수아,지민,은지,민준,서준,도윤,예준,시우,주원,하준,지호,준서,현우'),
    last: list('김,이,박,최,정,강,조,윤,장,임,한,오,서,신,권,황,안,송,류,홍'),
    city: list('서울,부산,인천,대구,대전,광주,울산,수원,성남,고양,용인,청주,전주,포항,제주'),
    full: (first, last) => `${last}${first}`,
  },
  pl: {
    first: list('Anna,Maria,Katarzyna,Małgorzata,Agnieszka,Barbara,Ewa,Zofia,Julia,Zuzanna,Piotr,Krzysztof,Andrzej,Tomasz,Paweł,Jan,Michał,Marcin,Jakub,Antoni'),
    last: list('Nowak,Kowalski,Wiśniewski,Wójcik,Kowalczyk,Kamiński,Lewandowski,Zieliński,Szymański,Woźniak,Dąbrowski,Kozłowski,Jankowski,Mazur,Kwiatkowski,Krawczyk,Piotrowski,Grabowski,Nowakowski,Pawłowski'),
    city: list('Warszawa,Kraków,Łódź,Wrocław,Poznań,Gdańsk,Szczecin,Bydgoszcz,Lublin,Białystok,Katowice,Gdynia,Częstochowa,Rzeszów,Toruń'),
    // Women's names end in -a here, and their -ski/-cki surnames in -ska/-cka.
    full: (first, last) => `${first} ${first.endsWith('a') ? last.replace(/ki$/, 'ka') : last}`,
  },
  ru: {
    first: list('Анна,Мария,Елена,Ольга,Наталья,Татьяна,Екатерина,Ирина,Дарья,Анастасия,Александр,Дмитрий,Максим,Сергей,Андрей,Алексей,Артём,Иван,Михаил,Николай'),
    last: list('Иванов,Смирнов,Кузнецов,Попов,Васильев,Петров,Соколов,Михайлов,Новиков,Фёдоров,Морозов,Волков,Алексеев,Лебедев,Семёнов,Егоров,Павлов,Козлов,Степанов,Никитин'),
    city: list('Москва,Санкт-Петербург,Новосибирск,Екатеринбург,Казань,Нижний Новгород,Челябинск,Самара,Омск,Ростов-на-Дону,Уфа,Красноярск,Воронеж,Пермь,Волгоград'),
    // Every surname here takes -а for a woman, and only women's names here end in -а/-я.
    full: (first, last) => `${first} ${/[ая]$/.test(first) ? `${last}а` : last}`,
  },
  uk: {
    first: list('Олена,Ольга,Наталія,Тетяна,Ірина,Марія,Анна,Софія,Анастасія,Дарина,Олександр,Андрій,Сергій,Володимир,Максим,Артем,Іван,Дмитро,Богдан,Тарас'),
    // Surnames that are the same for women and men.
    last: list('Мельник,Шевченко,Коваленко,Бондаренко,Ткаченко,Кравченко,Олійник,Шевчук,Поліщук,Бойко,Ткачук,Марченко,Савченко,Руденко,Петренко,Лисенко,Мороз,Клименко,Павленко,Кравчук'),
    city: list('Київ,Харків,Одеса,Дніпро,Запоріжжя,Львів,Кривий Ріг,Миколаїв,Вінниця,Полтава,Чернігів,Черкаси,Житомир,Суми,Івано-Франківськ'),
  },
};
