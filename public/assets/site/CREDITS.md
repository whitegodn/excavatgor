# 현장 모델 출처

아래 GLB 파일은 게임에 포함되어 오프라인에서 동작한다. 원본을 다시 내려받을 필요가 없다.

## Mint

각 모델의 원본 페이지에서 제공하는 [CC0 1.0](https://creativecommons.org/publicdomain/zero/1.0/) 자료를 사용했다. 원본 텍스처는 최대 1024픽셀로 줄이고 모델의 바닥을 높이 0에 맞췄다. 두 작업자에 몸통과 목 관절을 추가하고 12초 주기의 시선 전환 동작을 제작했다.

- [Construction worker character](https://mint.gg/free-3d-models/construction-worker-character)
- [Female construction worker](https://mint.gg/free-3d-models/female-construction-worker)
- [Silver sedan car](https://mint.gg/free-3d-models/silver-sedan-car)
- [Portable cement mixer](https://mint.gg/free-3d-models/portable-cement-mixer)
- [Steel wheelbarrow](https://mint.gg/free-3d-models/steel-wheelbarrow)

## 나무와 관목

Daniel Greenheck의 [EZ Tree](https://github.com/dgreenheck/ez-tree) 1.1.0과 Three.js GLTFExporter로 생성했다. 프로그램과 잎은 [MIT 라이선스](EZ-Tree-LICENSE.txt), 나무껍질은 ambientCG의 CC0 자료다. [텍스처 출처](https://github.com/dgreenheck/ez-tree/blob/main/src/app/public/textures/LICENSE.md)에서 세부 항목을 확인할 수 있다.

Ash Medium, Aspen Medium, Pine Small, Bush 2 프리셋의 가지 분할 수와 잎 밀도를 조정했다. 높이를 1로 정규화하고 수관 내부의 명암을 꼭짓점 색으로 저장했다. 잎에는 양면 알파 마스크를 사용한다.
