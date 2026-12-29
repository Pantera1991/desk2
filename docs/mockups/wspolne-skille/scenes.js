// The states of the mockup, only as data. `sk` goes to parts.tsx.
const at = "/skills?notices=none";
const SCENES = [
  { id: "roznice", group: "Droga", name: "1. Ekran", sk: {}, notes: [
    ["Jeden przycisk", "Na górze widać, kto czego nie ma, i jeden główny przycisk. Lista niżej jest dla tych, którzy chcą wybierać po jednym."],
    ["Co znika z dzisiejszego ekranu", "Trzy liczniki u góry (te same liczby są na zakładkach), kolumna „Tryb przekazania”, która w aplikacji nic nie robi, i zakładka „Wtyczki”, w której nic nie da się zmienić. Widać tylko agentów, którzy są na tym komputerze."]] },
  { id: "podglad", group: "Droga", name: "2. Podgląd", sk: { open: "preview" }, notes: [
    ["Widać, co kto dostanie", "Przy połączeniu stoi, czy uruchamia program na komputerze, czy łączy się ze stroną. Twarze pokazują, do kogo trafi."],
    ["Klucze tylko za zgodą", "Pole zgody jest na początku puste. Bez niego Desk daje resztę, a połączenia z kluczem pomija. Klucza nie widać nigdzie."]] },
  { id: "wynik", group: "Droga", name: "3. Wynik", sk: { open: "done" }, notes: [
    ["Co dalej", "Okno mówi, od kiedy to działa i których otwartych sesji dotyczy. „Cofnij” przywraca to, co było."]] },
  { id: "zgodne", group: "Droga", name: "4. Wszystko zgodne", sk: { state: "same" }, notes: [
    ["Spokój", "Nie ma już czego klikać. Zostaje „Cofnij” i przełącznik na przyszłość."]] },

  { id: "polaczenia", group: "Po jednym", name: "Połączenia", sk: { tab: "links" }, notes: [
    ["Przełącznik przy każdym", "„Wszyscy” włącza albo wyłącza jedno połączenie u wszystkich naraz. Skille mają taką samą kolumnę."]] },
  { id: "jedno", group: "Po jednym", name: "Jedno z kluczem", sk: { tab: "links", one: "CRM" }, notes: [
    ["Pytanie tylko przy kluczu", "Skill albo połączenie bez klucza włącza się od razu. Gdy trzeba przepisać klucz, Desk pyta."]] },
  { id: "nowe", group: "Po jednym", name: "Nowe połączenie w Claude", sk: { state: "same", waiting: true }, notes: [
    ["Nowy skill sam, połączenie po pytaniu", "Połączenie uruchamia program albo daje dostęp do danych, więc samo nie przechodzi, nawet gdy „Trzymaj takie same” jest włączone."]] },

  { id: "konflikt", group: "Kłopoty", name: "Inne ustawienia", sk: { open: "preview", conflict: true }, notes: [
    ["Domyślnie nic nie nadpisujemy", "Desk pokazuje, czym się różnią. Gdy różni się klucz, mówi tylko „inny klucz”."]] },
  { id: "brak", group: "Kłopoty", name: "Brak agenta", sk: { missing: ["opencode", "vibe"] }, notes: [
    ["Bez pustych kolumn", "Agent, którego nie ma na komputerze, nie zajmuje miejsca. Jest o nim jedno zdanie."]] },
  { id: "blad", group: "Kłopoty", name: "Błąd zapisu", sk: { open: "failed" }, notes: [
    ["Jeden błąd nie psuje reszty", "Pozostali agenci mają swoje. Uszkodzonego pliku Desk nie rusza."]] },
  { id: "czesc", group: "Kłopoty", name: "Coś nie odpowiada", sk: { open: "partial" }, notes: [
    ["Zapisane to nie to samo co działa", "Po zapisie Desk próbuje się połączyć i mówi, co nie odpowiada."]] },
  { id: "pusty", group: "Kłopoty", name: "Pusto", sk: { state: "empty" }, notes: [
    ["Od czego zacząć", "Gdy Claude nic jeszcze nie ma, nie ma czego rozdawać."]] },

  { id: "krotki", group: "Do wyboru", name: "Krótsza góra", sk: { short: true }, notes: [
    ["Druga wersja góry ekranu", "Bez listy agentów, samo zdanie i przycisk. Zajmuje mniej miejsca, ale nie widać, ilu rzeczy komu brakuje."]] },
].map((s) => ({ at, steps: [], ...s }));
window.SCENES = SCENES;
