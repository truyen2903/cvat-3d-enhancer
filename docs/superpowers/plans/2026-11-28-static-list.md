# Danh sách đứng yên — Implementation Plan

> **Đã thay thế** bởi `2026-11-30-static-follow-design.md` / `2026-11-30-static-follow.md`; code của bản này đã bị gỡ.

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Thay mục `place-by-anchor` bằng "danh sách đứng yên". Danh sách lưu theo job; người label tự thêm, thay, bỏ vật ở frame mình chọn. Ở frame bất kỳ, căn mọi vật trong danh sách theo một mốc. Phép xoay dùng ma trận nên đúng cả với box nghiêng.

**Architecture:** Có 4 lớp, mỗi lớp một file.

- `static-anchor.ts`: toán thuần. Biến đổi cảnh yaw-only cộng dịch z; xoay bằng ma trận Euler XYZ.
- `static-list-store.ts`: lưu và đọc danh sách trong `localStorage`, có kiểm tra hợp lệ.
- Planner thuần trong `static-list.ts`, kèm các nhánh mới trong `MultiObjectRunner` để dùng lại `commit`, `report`, `isCurrent` và `resolveStates`.
- `static-list-panel.ts`: bảng UI. Panel được nối vào `page-bridge.ts` cùng phím Alt+M.

Menu dùng lại `CanvasSelectionController`, thêm nhóm "Đứng yên".

**Tech Stack:** TypeScript strict, Vitest + jsdom, runtime không dùng React.

**Spec:** `docs/superpowers/specs/2026-11-28-static-list-design.md`. Bản trước là `2026-11-28-static-anchor-design.md`; phần `place-by-anchor` trong bản đó bị thay thế.

## Global Constraints

- Points `[x, y, z, rx, ry, rz, L, W, H, …]`, xoay theo `eulerXYZToMatrix` / `matrixToEulerXYZ` của `ortho-cuboid-editor.ts`.
- Biến đổi cảnh: `c' = Rz(θ)c + t`, `R' = Rz(θ)·R`. θ lấy từ hướng trục trước chiếu lên xy: `atan2(m[3], m[0])`.
- `rz'` chọn gần `rz` hiện tại nhất: `rz_cur + wrapPi(rz' − rz_cur)`. `wrapPi` trả về giá trị trong `[−π, π)`.
- Ngưỡng:
  - kích thước mốc lệch > `0.1` → từ chối;
  - mốc gần vuông khi `|L−W|/max(L,W) < 0.1` → chỉ cảnh báo;
  - lệch θ so với frame kề > `π/2` → từ chối (coi là mốc bị lật).
- Lưu trữ:
  - key `meow.staticList.v1.<jobId>` và index `meow.staticList.v1.index`;
  - tối đa 300 mục mỗi job, giữ 20 job gần nhất;
  - mục hỏng thì bỏ khi đọc.
- Mọi lệnh ghi đi qua `MultiObjectRunner.commit(writes, false)`, nên chỉ cần một lần Ctrl+Z và frame f±1 được ghim. Workspace Review bị chặn.
- Chỉ hỗ trợ track. Shape bị bỏ qua và được báo trong toast.
- Phím tắt Alt+M theo đúng mẫu `TOGGLE_HOTKEYS`: bỏ qua khi đang gõ trong input, khi giữ phím lặp (`repeat`), hoặc khi kèm Shift/Ctrl/Meta.
- Prettier 100 cột, không dùng `any`, file kebab-case, chuỗi UI bằng tiếng Việt.

## Review Focus

- Box nghiêng (rx = 3°, ry = 2°), cảnh quay 90°: độ nghiêng phải xoay theo, tổng sai lệch so với `Rz(θ)·R` dưới 1e-9 (Task 1).
- `localStorage` bị sửa tay thành JSON hỏng, số NaN, hoặc mảng 8 phần tử: không ném lỗi, chỉ bỏ mục hỏng (Task 2).
- Thêm vật mà vật active không nằm trong danh sách: không thay đổi gì, toast hướng dẫn (Task 3).
- Căn khi mốc ở f−1 lệch θ > 90° so với ở f: từ chối, không ghi (Task 3).
- Đổi job (URL `/jobs/:id` khác): bảng nạp danh sách của job mới; danh sách của job cũ không bị ghi đè (Task 5).

---

### Task 1: Toán biến đổi cảnh (sửa phần hướng)

**Files:**

- Modify: `src/integration/cvat/runtime/static-anchor.ts`. Bỏ `predictFromAnchor`, `pickReferenceFrame`, `insideKeyframes`, `checkAnchorConsistency`, `ANCHOR_MAX_YAW_DELTA`; giữ `anchorErrorAt1Deg` và `ANCHOR_SIZE_TOLERANCE`.
- Test: viết lại `tests/unit/static-anchor.test.ts`.

**Interfaces — Produces:**

- `export interface SceneTransform { readonly theta: number; readonly tx: number; readonly ty: number; readonly tz: number }`
- `export function wrapPi(radians: number): number`: trả về giá trị trong `[−π, π)`.
- `export function boxHeading(points: readonly number[]): number`: `atan2(m[3], m[0])` của `eulerXYZToMatrix(rx, ry, rz)`.
- `export function anchorTransform(from: readonly number[], to: readonly number[]): SceneTransform | null`: trả về null nếu box không hợp lệ (ít hơn 9 phần tử, có số không hữu hạn, hoặc L/W/H ≤ 0).
- `export function applyTransform(t: SceneTransform, box: readonly number[], near?: readonly number[]): number[] | null`: giữ L/W/H và các phần tử đuôi của `near ?? box`. `rz` được chọn gần `near[5]` nhất (nếu có `near`), ngược lại dùng `wrapYaw`.
- `export function checkAnchorSize(ref: readonly number[], now: readonly number[]): boolean`: true khi không trục nào lệch quá 10%.
- `export function isNearSquare(box: readonly number[]): boolean`

- [ ] **Step 1: Viết test thất bại**
  - `identity`: `anchorTransform(B, B)` cho `theta ≈ 0`, `tx = ty = tz ≈ 0`.
  - `round-trip`: `applyTransform(anchorTransform(B_K, B_f), B_K)` có 9 số đầu ≈ `B_f`. Thử với B phẳng và B nghiêng `rx = 0.05, ry = 0.03`.
  - `flat 90°`: mốc đi từ `[10,0,0,0,0,0,4,2,1.5]` sang `[0,0,0.5,0,0,π/2,4,2,1.5]`; box `[20,0,1,0,0,0.3,3,1,1]` ra ≈ `[0,10,1.5,0,0,0.3+π/2,3,1,1]`.
  - `tilt follows the scene`: box `rx = 3°, ry = 2°, rz = 0.3`, cảnh quay θ = 90°. So `eulerXYZToMatrix` của kết quả với `multiplyMat3(Rz(θ), R)`: mọi phần tử lệch < 1e-9.
  - `seam`: mốc đi từ ψ = 6.2 sang ψ = 0.1, `theta ≈ 0.1 − 6.2 + 2π`.
  - `near keeps continuity`: với `near[5] = −0.1` và rz tính ra ≈ 2π − 0.1, kết quả `[5]` ≈ −0.1.
  - `invalid`: input có 8 phần tử, có NaN, hoặc W = 0 → null.
  - `size and square`: L × 1.09 là ok, L × 1.11 bị từ chối; `isNearSquare([.., 2, 1.9, 1])` là true, `[.., 4, 2, 1]` là false.
  - Giữ test `anchorErrorAt1Deg` (30 m → 0.5236).
- [ ] **Step 2: Chạy** `npx vitest run tests/unit/static-anchor.test.ts`. Kỳ vọng: FAIL (chưa có các export mới).
- [ ] **Step 3: Viết code.** Phần xoay: `R' = multiplyMat3(axisAngleMatrix([0,0,1], θ), eulerXYZToMatrix(...))` rồi `matrixToEulerXYZ`. Phần tâm: `Rz(θ)·c + t`. Cập nhật comment đầu file, ghi đúng miền `[−π, π)`.
- [ ] **Step 4: Chạy** lại test, rồi `npm run typecheck`. Typecheck sẽ báo lỗi ở `runAnchor` vì các export cũ đã bị xoá. Xoá `runAnchor`, `case 'place-by-anchor'`, id và def `place-by-anchor` trong `multi-object-actions.ts`, key trong `labelFor` và mục menu trong `canvas-selection.ts`, cùng các test `place by static anchor` và assertion `place-by-anchor`. Kỳ vọng: typecheck, lint và `npm test` đều PASS.
- [ ] **Step 5: Commit** `refactor(anchor): compose scene transforms with rotation matrices`

### Task 2: Lưu trữ danh sách

**Files:**

- Create: `src/integration/cvat/runtime/static-list-store.ts`
- Test: `tests/unit/static-list-store.test.ts`

**Interfaces — Produces:**

- `export interface StaticListEntry { readonly clientID: number; readonly label: string; readonly clearFrame: number; readonly box: readonly number[]; readonly via: number | null; readonly hops: number; readonly savedAt: number }`
- `export const STATIC_LIST_MAX_ENTRIES = 300; export const STATIC_LIST_MAX_JOBS = 20;`
- `export class StaticListStore`:
  - `constructor(storage: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> | null, now: () => number = Date.now)`
  - `load(jobId: string): StaticListEntry[]`
  - `save(jobId: string, entries: readonly StaticListEntry[]): boolean`: trả về false khi storage null hoặc ném lỗi (ví dụ quota).
  - `clear(jobId: string): void`
- `export function parseEntries(raw: unknown): StaticListEntry[]`: kiểm tra từng mục, bỏ mục hỏng, bỏ mục trùng `clientID` (giữ mục xuất hiện sau).

- [ ] **Step 1: Viết test thất bại**
  - `round-trip`: save 2 mục rồi load ra đúng 2 mục.
  - `per job`: job "7" và job "8" không lẫn dữ liệu của nhau.
  - `corrupt`: `getItem` trả `'{'`, `'null'`, mảng có mục `box` 8 phần tử, mục có `NaN`, mục có `clearFrame: -1` → load ra `[]` hoặc chỉ các mục hợp lệ, không ném lỗi.
  - `caps`: save 301 mục thì lưu 300 mục mới nhất (theo `savedAt`); save cho job thứ 21 thì xoá key của job cũ nhất khỏi index.
  - `storage throws`: `setItem` ném lỗi thì `save` trả false; `storage = null` thì `load` trả `[]`.
- [ ] **Step 2: Chạy** `npx vitest run tests/unit/static-list-store.test.ts`. Kỳ vọng: FAIL.
- [ ] **Step 3: Viết code.** Dùng JSON và kiểm tra bằng tay (không kéo zod vào page-bridge). Index là mảng `{ jobId, usedAt }`.
- [ ] **Step 4: Chạy** lại test, rồi typecheck và lint. Kỳ vọng: PASS.
- [ ] **Step 5: Commit** `feat(static-list): persist static lists per job`

### Task 3: Planner và runner (tạo, thêm/cập nhật, bỏ, căn)

**Files:**

- Create: `src/integration/cvat/runtime/static-list.ts` (planner thuần)
- Modify: `src/integration/cvat/runtime/multi-object-actions.ts` (id, def, availability, `dispatch`, host)
- Test: `tests/unit/static-list.test.ts` (planner), `tests/unit/multi-object-actions.test.ts` (runner, dùng `createWorld` / `FakeObject` / `shapeish` / `makeRunner`)

**Interfaces:**

- Consumes: Task 1 (`anchorTransform`, `applyTransform`, `checkAnchorSize`, `isNearSquare`, `anchorErrorAt1Deg`, `wrapPi`), Task 2 (`StaticListEntry`).
- Produces (`static-list.ts`):
  - `planCreate(states: readonly CvatObjectStateLike[], frame: number, now: number): { entries: StaticListEntry[]; skippedNotTrack: number }`
  - `planUpsert(list: readonly StaticListEntry[], anchorNow: CvatObjectStateLike, others: readonly CvatObjectStateLike[], frame: number, now: number): { list: StaticListEntry[]; added: number; updated: number; skippedNotTrack: number } | { error: 'anchor-not-in-list' | 'anchor-size' }`
  - `planRemove(list, ids: readonly number[]): { list: StaticListEntry[]; removed: number }`
  - `planAlign(list, anchorNow: CvatObjectStateLike, statesNow: ReadonlyMap<number, CvatObjectStateLike>, neighborTheta: number | null): { writes: StateWrite[]; theta: number; error: number; nearSquare: boolean; missing: number } | { error: 'anchor-not-in-list' | 'anchor-size' | 'anchor-flip' }`. Phần ghi gồm mọi mục khác mốc có ở `statesNow` và không outside.
- Produces (`multi-object-actions.ts`):
  - `MultiActionId` thêm `'static-create' | 'static-upsert' | 'static-remove' | 'static-align'`, group mới với scope `'static'`.
  - `MultiActionHost` thêm `staticList?: { get(): readonly StaticListEntry[]; set(next: readonly StaticListEntry[]): void }`.
  - `ActionAvailability` thêm `staticListSize: number; activeInList: boolean; selectedInList: number`.
  - Điều kiện hiện mục:
    - `static-create` khi `staticListSize === 0 && selectionSize > 0`;
    - `static-upsert` khi `staticListSize > 0 && activeInList && selectionSize > 0`;
    - `static-remove` khi `selectedInList > 0`;
    - `static-align` khi `activeInList`.
  - `public async runStatic(id, selection, activeID): Promise<boolean>`: được gọi từ `run`; `static-align` dùng `commit`.
- Toast:
  - `Đã tạo danh sách đứng yên: N vật (frame f)`
  - `Đã thêm A, cập nhật U vật qua mốc #M`
  - `Đã bỏ N vật khỏi danh sách`
  - `Đã căn N vật theo mốc #M (xoay θ°; sai ~e m nếu yaw mốc lệch 1°)`
  - các lỗi: `Click một vật đã có trong danh sách làm mốc trước.`, `Mốc đổi kích thước > 10% so với lúc lưu`, `Mốc có thể bị lật hướng so với frame kề`.

- [ ] **Step 1: Viết test thất bại**
  - Planner:
    - `create` bỏ qua shape;
    - `upsert` thay `clearFrame` và `box` khi vật đã có, gán `hops = anchor.hops + 1` và `via = anchor.id`;
    - `upsert` trả `anchor-not-in-list` khi mốc chưa có trong danh sách;
    - `remove` không đụng các mục khác;
    - `align` với cảnh quay 90°: vật khác được đặt đúng (tính kỳ vọng bằng `applyTransform`), và `near` giữ `rz` liền mạch;
    - `align` trả `anchor-flip` khi `|wrapPi(θ − neighborTheta)| > π/2`; trả `anchor-size` khi kích thước mốc lệch 1.2×;
    - một round-trip qua hai frame: tạo ở frame 2, thêm Y qua mốc ở frame 5, căn ở frame 8 → Y khớp vị trí đã dựng sẵn.
  - Runner:
    - `static-align` ghi một transaction, giữ nguyên f±1, một lần Ctrl+Z trả lại như cũ;
    - đổi frame trong lúc đọc frame kề → toast `ABORTED`, không ghi;
    - workspace Review → bị chặn (lỗi có sẵn từ `run`);
    - availability: mỗi mục `static-*` hiện đúng theo các điều kiện ở trên.
- [ ] **Step 2: Chạy** `npx vitest run tests/unit/static-list.test.ts tests/unit/multi-object-actions.test.ts`. Kỳ vọng: test mới FAIL, test cũ PASS.
- [ ] **Step 3: Viết code.** `neighborTheta` lấy từ `readFrameStates(job, f−1)`; nếu không có mốc ở f−1 thì thử f+1; nếu cả hai đều không có thì truyền null (bỏ qua kiểm tra). Phải gọi `isCurrent()` sau mỗi lần `await`. Thêm key vào `labelFor` để typecheck không đỏ.
- [ ] **Step 4: Chạy** hai file test, rồi typecheck và lint. Kỳ vọng: PASS.
- [ ] **Step 5: Commit** `feat(static-list): create, update, remove and align static lists`

### Task 4: Nhóm menu "Đứng yên"

**Files:**

- Modify: `src/integration/cvat/runtime/canvas-selection.ts` (`CanvasSelectionHost.staticListInfo`, `availability()`, `labelFor`, nhóm menu)
- Test: `tests/unit/canvas-selection.test.ts`

**Interfaces — Produces:** `staticListInfo: () => { size: number; ids: ReadonlySet<number> }` trên `CanvasSelectionHost`. Nhãn ngắn trong menu:

- `Tạo danh sách (frame này)`
- `Thêm / cập nhật`
- `Bỏ khỏi danh sách`
- `Căn theo mốc này`

- [ ] **Step 1: Viết test thất bại**
  - Thứ tự nhóm là `['Cặp', 'Lọc', 'Hiển thị', 'Theo gốc', 'Đứng yên', 'Khác']`.
  - Danh sách rỗng: chỉ hiện "Tạo danh sách".
  - Có danh sách và vật active nằm trong đó: hiện "Thêm / cập nhật" và "Căn theo mốc này".
  - Không còn mục nào có `data-action="place-by-anchor"`.
  - Toolbar nhanh không đổi.
- [ ] **Step 2: Chạy** `npx vitest run tests/unit/canvas-selection.test.ts`. Kỳ vọng: FAIL.
- [ ] **Step 3: Viết code** theo đúng Interfaces ở trên. Sửa `setup()` trong test thêm `staticListInfo: vi.fn(() => ({ size: 0, ids: new Set() }))`.
- [ ] **Step 4: Chạy** lại test, rồi typecheck. Kỳ vọng: PASS.
- [ ] **Step 5: Commit** `feat(static-list): add Đứng yên group to the selection menu`

### Task 5: Bảng "⚓ Đứng yên", phím Alt+M và nối vào page-bridge

**Files:**

- Create: `src/integration/cvat/runtime/static-list-panel.ts`
- Modify: `src/entrypoints/page-bridge.ts` (khởi tạo store và panel, truyền `staticList` vào `MultiObjectRunner`, truyền `staticListInfo` vào selection host, gọi `panel.contextChanged` ở dòng ~1524, Alt+M trong `onToggleHotkey` hoặc trong một handler riêng, gọi `dispose` ở dòng ~892)
- Test: `tests/unit/static-list-panel.test.ts`

**Interfaces — Produces:**

- `export interface StaticListPanelHost { getJobId(): string | null; getFrame(): number | null; getActiveClientID(): number | null; listPresent(): Promise<ReadonlySet<number> | null>; activate(id: number): void; runAlign(): Promise<void>; selectAll(ids: readonly number[]): void; toast(m: string, k: MeowToastKind): void }`
- `export class StaticListPanel`:
  - `constructor(doc: Document, store: StaticListStore, host: StaticListPanelHost)`
  - `get(): readonly StaticListEntry[]`
  - `set(next: readonly StaticListEntry[]): void`: lưu vào store, rồi render lại.
  - `contextChanged(frame: unknown, activeID: unknown): void`: đổi job thì nạp lại danh sách; đổi frame thì làm mới ●/○ (async, bỏ kết quả cũ nếu frame đã đổi tiếp).
  - `dispose(): void`
- `jobId`: lấy `id` của job instance nếu là số nguyên; nếu không thì lấy từ regex `/jobs/(\d+)` trên `location.pathname`.
- Alt+M: gọi `multiRunner.run('static-align', [], active)`; nếu `!activeInList` thì toast hướng dẫn.
- `CanvasSelectionController` thêm `public select(ids: readonly number[]): void`, dùng cho mục "Chọn cả danh sách" (gọi `setSelected` sau khi lọc các id có trong `drawnObjects`).

- [ ] **Step 1: Viết test thất bại**
  - Danh sách rỗng thì không có node `.meow-static-list`.
  - Có 3 mục thì hiện 3 dòng, mỗi dòng có `#id`, `rõ: frame g`, nhãn `gốc` hoặc `qua #M`, ⚠ khi `hops >= 2`.
  - Nút `[⊙]` gọi `activate(id)`.
  - Nút `[✕]` bỏ mục khỏi danh sách, lưu vào store và toast `Đã bỏ #id`.
  - Nút Căn bị disable khi vật active không nằm trong danh sách, có `title` giải thích.
  - "Xoá hết" hỏi xác nhận bằng nút thứ hai trong bảng, không dùng `confirm()`.
  - Đổi job thì nạp lại danh sách.
  - ●/○ theo `listPresent`; kết quả trả về sau khi frame đã đổi tiếp thì bị bỏ.
  - `dispose` gỡ mọi node và listener.
  - Bàn phím: mọi nút đều là `<button>`, có `aria-label`, Tab đi được qua các nút.
- [ ] **Step 2: Chạy** `npx vitest run tests/unit/static-list-panel.test.ts`. Kỳ vọng: FAIL.
- [ ] **Step 3: Viết code.** Panel dùng `ensureMeowStyle` và `decorateMeowSurface`. Đặt panel dưới toolbar vùng chọn, góc trên trái của canvas perspective, kéo được và thu gọn được; trạng thái thu gọn lưu trong localStorage `meow.staticList.v1.ui`. Thêm CSS `.meow-static-list` vào `meow-ui.ts` (giới hạn `max-height`, `overflow-y: auto`). Kiểm tra trên bundle CVAT xem có phím tắt Alt+M nào trùng: `grep -o 'alt+m' -i` trên `cvat-ui*.min.js` mà `docs/canvas-performance-baseline.md` có nhắc. Nếu trùng thì dùng Alt+N và ghi Ruling.
- [ ] **Step 4: Chạy** test panel, `npm test`, typecheck và lint. Kỳ vọng: PASS.
- [ ] **Step 5: Commit** `feat(static-list): add static list panel and Alt+M align`

### Task 6: Docs, kiểm tra toàn bộ, build

**Files:** `README.md` (thay mục "Đặt theo mốc tĩnh" bằng phần "Danh sách đứng yên" và vòng làm việc 3 bước), `docs/compatibility.md` (đoạn `place-by-anchor` → `static-*`: localStorage key, transform, kiểm tra frame kề), `docs/ui-guide.md` (nhóm menu và sơ đồ bảng), `docs/threat-model.md` (thêm một dòng: dữ liệu danh sách trong `localStorage` của trang là không tin cậy và được kiểm tra khi đọc).

- [ ] **Step 1: Cập nhật docs** như trên.
- [ ] **Step 2: Chạy** `npm run typecheck && npm run lint && npm test && npm run test:security`. Kỳ vọng: PASS. `format:check` chỉ được báo 17 file có sẵn.
- [ ] **Step 3: Commit** `docs(static-list): document static lists`
- [ ] **Step 4: Chạy** `npm run build:all && npm run test:e2e`. Kỳ vọng: PASS. Commit `build: regenerate Chrome and Firefox bundles`.
- [ ] **Step 5: Kiểm tra tay trên CVAT 3D (job pre-label)**:
  - tạo danh sách ở một frame rõ;
  - thêm một vật qua mốc ở frame khác;
  - căn bằng Alt+M ở frame thứ ba;
  - Ctrl+Z một lần trả lại như cũ;
  - tải lại trang, danh sách vẫn còn;
  - các tính năng cũ vẫn chạy: Shift+click, marquee, Theo gốc, Alt+P / Alt+[.
