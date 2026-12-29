# Próba na żywo Deska 2.0.21 na Windowsie

29.12.2026, od 10:41. Maszyna OSMates „Desk Windows” (Windows 11 Pro 26H2, ARM, 4 rdzenie, 8 GB, bez internetu). Instalatory x64 z `8a83d68f`, sumy SHA-256 zgodne ze zleceniem. Desk działa przez emulację, więc liczby służą tylko do porównania 2.0.20 z 2.0.21. Agentem był udawany `claude.exe`, żadnego konta nie użyto.

## Wyniki

### 1. Aktualizacja 2.0.20 → 2.0.21

| Punkt | Wynik | Dowód |
| --- | --- | --- |
| Instalator na wierzch, droga domyślna („Uninstall before installing”) | DZIAŁA | `desk.exe` 2.0.21; „Delete the application data” jest domyślnie odznaczone |
| Start na danych z 2.0.20 | DZIAŁA | Projekt `sklep`, 4 sesje (2 czaty, terminal, długa rozmowa Alfa) w tej samej kolejności, treść rozmów na ekranie |
| Szkic | DZIAŁA | „SZKIC z wersji 2020 zażółć” w polu, kursor na końcu |
| Ustawienia | DZIAŁA | Motyw „Bursztyn”, „Pytaj o zgodę”, imię |
| „Co nowego” | DZIAŁA | „1 nowa wersja” w menu, „Co zmieniło się w wersji 2.0.21”, 5 pozycji |
| „Run Desk 2” na końcu instalatora | NIE SPRAWDZONE | Desk nie wstał w ciągu 50 s, w 2.0.20 tak samo. W dzienniku Defender nie może połączyć się z serwerem Microsoftu (maszyna bez internetu), działa też `smartscreen.exe`. Skrót na pulpicie otwiera Deska od razu |
