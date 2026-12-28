# Polskie profile głosów ZONOS3-Mini (syntetyczne)

Cztery pliki `.npy` (`Piotr.npy`, `Marek.npy`, `Anna.npy`, `Kasia.npy`, po 896 bajtów — 192-wymiarowe wektory `float32`) są w całości **syntetyczne**:

- Powstały za pomocą oficjalnego modułu projektowania głosu `steer.gguf` z repozytorium `Zyphra/ZONOS3-Mini` (licencja **Apache-2.0**, kierunek `accents_l1.pol` oraz suwaki `identity.gender`, `identity.age`, `pitch.pitch`) na bazie gotowych głosów dostarczonych z modelem na tej samej licencji, a następnie zostały zakodowane koderem `spk-encoder` modelu do stałych wektorów mówcy.
- **Nie użyto głosu ani nagrania żadnej prawdziwej osoby** (brak klonowania głosu).
- Domyślny głos Deska to **Piotr** (`Piotr.npy`); pozostałe trzy (`Marek`, `Anna`, `Kasia`) są dostępne do wyboru w ustawieniach.
- Licencja profili pochodnych: **Apache-2.0** (zgodna z wagami `Zyphra/ZONOS3-Mini`).
- Plik `../laci_heads/zonos3_mini_heads_pl.json` pochodzi z przypiętego commita `Zyphra/ZONOS3-Mini` (`9d9dfaae33f8b8303f22966e7b047fb976f261b2`, licencja **MIT**) i służy do czystego ucinania krótkich polskich wypowiedzi (`short_text: "auto"`).
