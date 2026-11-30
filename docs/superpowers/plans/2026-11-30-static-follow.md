# Nhóm đứng yên: kéo theo và mọi frame — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Gỡ hẳn "danh sách đứng yên" cũ và làm lại thành **nhóm đứng yên** gồm:

- ràng buộc nhóm và thêm xe vào nhóm ở frame khác;
- **kéo theo**: sửa một xe thì cả nhóm đi theo (cách A);
- **WASD/QE di chuyển cả nhóm** trong một lần Ctrl+Z (cách C);
- căn theo phạm vi **Frame này | Mọi frame**.

**Architecture:**

- Giữ `static-anchor.ts` (toán ma trận).
- Mô hình nhóm thuần trong `static-group.ts`, lưu trữ trong `static-group-store.ts`.
- Bộ phát hiện sửa xe thuần trong `static-follow.ts`.
- Các lệnh ghi đi qua `MultiObjectRunner.commit` / `writeStatesAtFrame`.
- Bảng UI mới `static-group-panel.ts`.
- Nối vào `page-bridge.ts`: Redux listener, `commitPoints`, Alt+M.

**Tech Stack:** TypeScript strict, Vitest + jsdom.

**Spec:** `docs/superpowers/specs/2026-11-30-static-follow-design.md`. Bối cảnh toán và lưu trữ lấy từ `2026-11-28-static-list-design.md`, nhưng bản đó đã bị thay thế.

## Global Constraints

- Toán: `anchorTransform`, `applyTransform`, `checkAnchorSize`, `isNearSquare`, `wrapPi`, `anchorErrorAt1Deg` từ `static-anchor.ts`.
- Ngưỡng:
  - kích thước lệch > 0.1 → từ chối;
  - lệch hướng so với frame kề > π/2 → coi là lật (bỏ qua được nếu chạy lại trong 10 s);
  - giới hạn 2000 frame.
- Định danh xe: theo `serverID` khi có, nếu không thì theo `clientID`. Label phải khớp mới được ghi.
- Lưu trữ: key `meow.staticGroup.v1.<jobId>`; xoá các key cũ `meow.staticList.v1.*` khi khởi động.
- Mặc định: _Kéo theo_ tắt (lưu ở `meow.staticGroup.v1.ui`); _Phạm vi_ = _Frame này_ (không lưu). Alt+M luôn chỉ áp cho _Frame này_.
- Ghi annotation chỉ qua `writeStatesAtFrame`. Không đổi `cvat-annotation-write.ts` và `OrthoCuboidEditor`.
- Chuỗi UI bằng tiếng Việt; dữ liệu lấy từ trang chỉ gán qua `textContent`.
- Không dùng `any`; Prettier 100 cột.

## Review Focus

- Ctrl+Z hai lần sau khi kéo theo: lần 1 trả các xe khác, lần 2 trả xe đã kéo, và **không** tự kéo theo lại (Task 3).
- Redo khi stack redo còn đúng 1 bước (trường hợp mơ hồ): không kéo theo (Task 3).
- WASD/QE khi _Kéo theo_ bật nhưng mốc bị coi là lật: vẫn ghi riêng xe active như cũ, toast lý do (Task 4).
- _Mọi frame_ khi một frame giữa có mốc lật: bỏ frame đó, các frame khác vẫn ghi, toast đếm (Task 4).
- Tắt _Kéo theo_ rồi kéo xe trong nhóm: không có gì tự di chuyển (Task 6).

---

### Task 1: Gỡ bản "danh sách đứng yên" cũ

**Files:**

- Delete: `src/integration/cvat/runtime/static-list.ts`, `static-list-store.ts`, `static-list-panel.ts`; `tests/unit/static-list.test.ts`, `static-list-store.test.ts`, `static-list-panel.test.ts`
- Modify:
  - `multi-object-actions.ts`: bỏ id/def `static-*`, `runStatic`, `staticError`, `flipOverride`, `neighborAnchors`, host `staticList`, các trường availability `static*`;
  - `canvas-selection.ts`: bỏ `staticListInfo`, `staticAvailability`, nhóm "Đứng yên", `select()`, `expectActive()`, nhãn `static-*`;
  - `page-bridge.ts`: bỏ panel, Alt+M, `currentJobId`, `activateObject` (đưa lại vào `activate` của selection host);
  - `meow-ui.ts`: bỏ CSS `.meow-static-list*`;
  - README, `compatibility.md`, `ui-guide.md`, `threat-model.md` (bỏ TM-06);
  - đầu hai file `2026-11-28-static-list*`: thêm dòng "Đã thay thế bởi 2026-11-30-static-follow".
- Giữ: `static-anchor.ts`, `tests/unit/static-anchor.test.ts`, trường `serverID` trong `CvatObjectStateLike` (bản mới dùng).

- [ ] **Step 1:** Xoá và sửa như trên. `grep -rn "static-list\|staticList\|static-create\|static-align\|Đứng yên" src tests README.md docs/*.md` chỉ còn khớp trong các docs đã đánh dấu thay thế.
- [ ] **Step 2: Chạy** `npm run typecheck && npm run lint && npm test`. Kỳ vọng: PASS. Số test giảm đúng bằng số test cũ đã xoá; các test khác không đổi.
- [ ] **Step 3: Commit** `revert(static-list): remove static lists before the follow-mode rewrite`

### Task 2: Mô hình nhóm và lưu trữ

**Files:** Create `src/integration/cvat/runtime/static-group.ts`, `static-group-store.ts`; Test `tests/unit/static-group.test.ts`, `tests/unit/static-group-store.test.ts`

**Interfaces — Produces:**

- `export interface GroupMember { readonly clientID: number; readonly serverID: number | null; readonly label: string; readonly refFrame: number; readonly box: readonly number[] }`. `box` nằm trong hệ tọa độ của nhóm (frame tạo nhóm).
- `planGroupCreate(states, frame): { members: GroupMember[]; skipped: number }`
- `planGroupAdd(members, anchorNow, others, frame, neighbors, allowFlip): { members; added; updated; skipped; theta; nearSquare } | { error: GroupError }`
- `planGroupRemove(members, ids): { members; removed }`
- `planGroupAlign(members, anchorNow, anchorPoints: readonly number[] | null, states, neighbors, allowFlip): { writes: StateWrite[]; anchorWrite: StateWrite | null; theta; errorAt1Deg; nearSquare; missing; mismatched } | { error: GroupError }`. Khi `anchorPoints` khác null thì mốc dùng box mới đó, và `anchorWrite` ghi mốc (dùng cho cách C).
- `remapMembers(members, states): { members; changed }`
- `type GroupError = 'anchor-not-in-group' | 'anchor-invalid' | 'anchor-size' | 'anchor-flip' | 'anchor-mismatch'`
- `class StaticGroupStore { load(jobId); save(jobId, members): boolean; clear(jobId); static purgeLegacy(storage): void }`. Có kiểm tra hợp lệ khi đọc; tối đa 300 xe và 20 job.

- [ ] **Step 1: Viết test thất bại.** Lấy cùng các ca đã chứng minh được ở bản trước, viết lại cho API mới:
  - tạo nhóm bỏ qua shape/outside;
  - thêm qua mốc ra đúng box trong hệ nhóm;
  - căn quay 90° đúng, rz liền mạch nhờ `near`;
  - round-trip qua 3 frame;
  - từ chối lật trừ khi `allowFlip`;
  - từ chối khi label lệch;
  - ánh xạ lại theo `serverID`;
  - `anchorPoints` khác null: mốc được ghi với box mới, các xe khác căn theo box mới;
  - store: round-trip, dữ liệu hỏng, giới hạn, `purgeLegacy` xoá mọi key `meow.staticList.v1.*` và giữ các key khác.
- [ ] **Step 2: Chạy** `npx vitest run tests/unit/static-group.test.ts tests/unit/static-group-store.test.ts`. Kỳ vọng: FAIL.
- [ ] **Step 3: Viết code.**
- [ ] **Step 4: Chạy** lại, rồi typecheck. Kỳ vọng: PASS.
- [ ] **Step 5: Commit** `feat(static-group): add group model and storage`

### Task 3: Bộ phát hiện sửa xe (kéo theo, cách A)

**Files:** Create `src/integration/cvat/runtime/static-follow.ts`; Test `tests/unit/static-follow.test.ts`

**Interfaces — Produces:**

- `export interface FollowSnapshot { frame: number | null; jobId: string | null; states: readonly CvatObjectStateLike[]; undo: number; redo: number; members: ReadonlySet<number>; enabled: boolean; busy: boolean }`
- `export type FollowEvent = { kind: 'follow'; anchor: number } | { kind: 'resized'; id: number } | null`
- `export class FollowWatcher { observe(s: FollowSnapshot): FollowEvent; reset(): void }`

- [ ] **Step 1: Viết test thất bại**
  - Thao tác mới: `undo` +1, `redo = 0`, đúng một xe trong nhóm đổi vị trí → `{follow, anchor}`.
  - Ctrl+Z: `undo` −1 → null, kể cả khi một xe đổi.
  - Redo: `redo` giảm → null.
  - Mơ hồ: `redo_baseline = 1` → `redo = 0` và `undo` +1 → null.
  - Hai xe đổi cùng lúc → null.
  - Một xe đổi kích thước > 10% → `{resized}`.
  - Xe ngoài nhóm đổi → null.
  - Đổi frame hoặc job → null, rồi chụp lại baseline: thao tác kế tiếp so với baseline mới.
  - `busy` hoặc `enabled = false` → null và vẫn chụp lại baseline.
  - Nhóm rỗng → null mà không duyệt `states` (dùng spy trên mảng để kiểm tra).
- [ ] **Step 2: Chạy** `npx vitest run tests/unit/static-follow.test.ts`. Kỳ vọng: FAIL.
- [ ] **Step 3: Viết code.** Baseline là `Map<clientID, 9 số>`, chỉ cho các xe trong nhóm.
- [ ] **Step 4: Chạy** lại. Kỳ vọng: PASS.
- [ ] **Step 5: Commit** `feat(static-group): detect user edits for follow mode`

### Task 4: Runner — các lệnh nhóm, di chuyển cả nhóm, mọi frame

**Files:** Modify `multi-object-actions.ts`; Test `tests/unit/multi-object-actions.test.ts`

**Interfaces — Produces:**

- `MultiActionId` thêm `'group-create' | 'group-add' | 'group-remove' | 'group-align'`, scope `'group'`.
- `ActionAvailability` thêm `groupSize?`, `activeInGroup?`, `selectedInGroup?`. Điều kiện hiện mục:
  - `group-create` khi `groupSize === 0 && selectionSize > 0`;
  - `group-add` khi `groupSize > 0 && selectionSize > 0`;
  - `group-remove` khi `selectedInGroup > 0`;
  - `group-align` khi `activeInGroup`.
- `MultiActionHost.group?: { get(): readonly GroupMember[]; set(next): void }`
- `public async runGroupMove(clientID: number, points: number[]): Promise<'group' | 'single' | 'failed'>`: `'single'` nghĩa là chỉ ghi được mốc (khi kế hoạch kéo theo bị từ chối), có toast lý do.
- `public async runGroupAllFrames(anchor: number): Promise<boolean>`
- `public async countAnchorFrames(anchor: number): Promise<number | null>`: dùng cho bước xác nhận _Mọi frame_.
- Override lật một lần trong 10 s, dùng chung cho `group-align`, `group-add`, `runGroupMove` và `runGroupAllFrames`.

- [ ] **Step 1: Viết test thất bại** (trên `createWorld`):
  - `group-create`, rồi `group-align` ở frame khác → đúng vị trí, f±1 giữ nguyên, 1 lần Ctrl+Z.
  - `runGroupMove`: ghi mốc và xe khác trong **một** transaction (`saveStates` được gọi 1 lần); Ctrl+Z một lần trả cả hai.
  - `runGroupMove` khi mốc bị coi là lật → `'single'`: chỉ mốc được ghi, có toast lý do.
  - `runGroupAllFrames`:
    - trên 5 frame, frame 3 có mốc lật → ghi 4 frame, toast "bỏ 1 frame";
    - `saveStates` được gọi 4 lần;
    - giới hạn 2000 frame;
    - đổi frame trong lúc chạy vẫn ghi xong, nhưng không gọi refresh khi frame đã khác (như `runClusterFrames`).
  - Workspace Review: chặn `group-align`, `runGroupMove`, `runGroupAllFrames`; cho phép `group-create/add/remove`.
  - Availability theo các điều kiện ở trên.
- [ ] **Step 2: Chạy** `npx vitest run tests/unit/multi-object-actions.test.ts`. Kỳ vọng: test mới FAIL.
- [ ] **Step 3: Viết code.** `runGroupMove` không có selection nên tự lấy `scope` bằng `readCvatContext`, dùng chung `busy` / `isCurrent` với `run`.
- [ ] **Step 4: Chạy** lại, rồi typecheck và lint. Kỳ vọng: PASS.
- [ ] **Step 5: Commit** `feat(static-group): group actions, group move and all-frames align`

### Task 5: Menu và bảng nhóm

**Files:**

- Create `src/integration/cvat/runtime/static-group-panel.ts`
- Modify `canvas-selection.ts` (nhóm menu, `groupInfo` trên host, `expectActive(id)`, `select(ids)`), `meow-ui.ts` (CSS `.meow-static-group*`)
- Test `tests/unit/static-group-panel.test.ts`, `tests/unit/canvas-selection.test.ts`

**Interfaces — Produces:**

- Nhãn menu, nhóm **"Nhóm đứng yên"**: `Ràng buộc nhóm (frame này)`, `Thêm vào nhóm`, `Bỏ khỏi nhóm`, `Căn theo xe này`.
- `StaticGroupPanelHost { getJobId; getActiveClientID; listFrame(); activate(id); align(scope: 'frame' | 'all'); countAllFrames(): Promise<number | null>; selectAll(ids); toast }`
- `class StaticGroupPanel { get(); set(next); info(); followEnabled(): boolean; contextChanged(frame, activeID); dispose() }`

- [ ] **Step 1: Viết test thất bại**
  - Bảng ẩn khi nhóm rỗng.
  - Công tắc 🔗 _Kéo theo_: mặc định tắt, có `aria-pressed`, lưu theo người dùng, khi bật bảng có class `is-following`.
  - _Phạm vi_: mặc định _Frame này_. Chọn _Mọi frame_ rồi bấm Căn → gọi `countAllFrames` và hiện xác nhận "Căn N frame?". Bấm [Căn N frame] → `align('all')`; bấm [Huỷ] → không gọi gì.
  - Mỗi dòng: ●/○, `#id`, label, `rõ: frame g`, nút ⊙ (gọi `activate`), nút ✕.
  - Danh sách tạo trước Redux update đầu tiên vẫn được lưu.
  - Đổi job thì nạp lại nhóm của job đó.
  - Ánh xạ lại `serverID` từ dữ liệu frame.
  - `dispose` gỡ sạch node và listener.
  - Menu: nhóm "Nhóm đứng yên" có 4 mục theo đúng các điều kiện hiện mục; thứ tự các nhóm là `['Cặp','Lọc','Hiển thị','Theo gốc','Nhóm đứng yên','Khác']`.
  - `expectActive` giữ vùng chọn.
- [ ] **Step 2: Chạy** hai file test. Kỳ vọng: FAIL.
- [ ] **Step 3: Viết code.**
- [ ] **Step 4: Chạy** lại, rồi typecheck. Kỳ vọng: PASS.
- [ ] **Step 5: Commit** `feat(static-group): menu group and group panel`

### Task 6: Nối vào page-bridge, docs, build

**Files:** Modify `src/entrypoints/page-bridge.ts`, `README.md`, `docs/compatibility.md`, `docs/ui-guide.md`, `docs/threat-model.md` (TM-06 mới cho `meow.staticGroup.v1.*`)

- [ ] **Step 1: Nối vào page-bridge**
  - Khởi tạo store (gọi `purgeLegacy`) và panel.
  - Truyền `group` vào runner và `groupInfo` vào selection host.
  - Trong `handleGlobalStateUpdateImpl`, gọi `panel.contextChanged`. Sau đó gọi `watcher.observe` với `annotations.states` và độ dài `annotations.history.undo/redo`:
    - `{follow}` → `multiRunner.run('group-align', [], anchor)` kèm toast "Đã kéo theo … (Ctrl+Z 2 lần …)";
    - `{resized}` → toast.
  - `commitPoints`: nếu `panel.followEnabled()` và `clientID` nằm trong nhóm thì gọi `runGroupMove`; trả về `'failed'` thì quay lại `commitCuboidPoints`. Ngược lại vẫn gọi `commitCuboidPoints` như cũ.
  - Alt+M → `group-align` (_Frame này_).
  - ⊙ → `selection.expectActive(id)` rồi kích hoạt xe.
  - `dispose`.
- [ ] **Step 2: Kiểm tra** `npm run typecheck && npm run lint && npm test && npm run test:security`. Kỳ vọng: PASS. Chạy thêm mutation check: bỏ điều kiện `redo === 0` trong watcher thì test Ctrl+Z hoặc redo phải đỏ.
- [ ] **Step 3: Docs.** README có phần "Nhóm đứng yên", trình bày 5 bước theo đúng quy trình của người label, kèm _Kéo theo_, phím WASD/QE và _Mọi frame_. Cập nhật `compatibility` (dùng `annotations.history`, chặn `commitPoints`), `ui-guide` và `threat-model`. Commit `docs(static-group): document static groups and follow mode`.
- [ ] **Step 4: Build** bằng `npm run build:all && npm run test:e2e`. Kỳ vọng: PASS. Commit `build: regenerate Chrome and Firefox bundles`.
- [ ] **Step 5: Kiểm tra tay trên job Fenika**
  - ràng buộc dãy xe ở frame rõ, thêm xe ở frame khác;
  - bật _Kéo theo_, kéo một xe → các xe khác đi theo; Ctrl+Z hai lần trả lại như cũ và không tự kéo lại;
  - WASD/QE di chuyển cả nhóm, Ctrl+Z một lần;
  - _Mọi frame_ có bước xác nhận;
  - Alt+P / Alt+[ và Shift+click vẫn chạy như trước.
