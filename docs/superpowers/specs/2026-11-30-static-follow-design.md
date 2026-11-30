# Kéo theo nhóm đứng yên và áp dụng mọi frame — design

Chốt trong chat ngày 2026-11-30. Mở rộng `2026-11-28-static-list-design.md`. Trạng thái: chờ duyệt.

## Bối cảnh (job Fenika)

Dãy xe đỗ trên vỉa hè. Xe không di chuyển nên khoảng cách, độ cao mặt đất và hướng xe giữ nguyên.
Pre-label giữ **cùng ID** qua mọi frame; xe bị che ở frame giữa vẫn có box nhưng box sai. Người
label đã có "danh sách đứng yên" (nhóm ràng buộc) từ bản trước.

## Gỡ bỏ bản cũ trước khi làm lại

Người label đã test bản "danh sách đứng yên" (commit `fe12440..dccc16b`) và thấy không dùng được.
Gỡ hẳn, không giữ tương thích:

- Code: `static-list.ts`, `static-list-store.ts`, `static-list-panel.ts`; các lệnh `static-*` và
  `runStatic` trong `multi-object-actions.ts`; nhóm menu "Đứng yên", `staticListInfo`,
  `select()`, `expectActive()` trong `canvas-selection.ts`; panel, Alt+M và `currentJobId` trong
  `page-bridge.ts`; CSS `.meow-static-list*`; trường `serverID` thêm vào `CvatObjectStateLike`
  nếu bản mới không dùng.
- Test: `static-list*.test.ts` và các test `static-*` trong `multi-object-actions.test.ts`,
  `canvas-selection.test.ts`.
- Docs: phần "Danh sách đứng yên" trong README, `compatibility.md`, `ui-guide.md`, TM-06 trong
  `threat-model.md`; đánh dấu spec/plan `2026-11-28-static-list*` là đã thay thế.
- Dữ liệu cũ trong `localStorage` (`meow.staticList.v1.*`): bản mới xoá các key này khi khởi động.
- **Giữ lại** `static-anchor.ts` (toán biến đổi cảnh bằng ma trận, đã kiểm tra bằng số, kể cả box
  nghiêng), trừ khi người label muốn bỏ luôn.

## Mục tiêu

1. **Kéo theo (cách A):** bật 🔗 _Kéo theo_. Khi người label kéo, xoay hoặc nhập số cho **một** xe
   trong nhóm (view 3D, Top/Side/Front, sidebar, mọi công cụ của CVAT), ngay sau khi CVAT lưu thay
   đổi, Meow căn lại các xe còn lại theo xe vừa sửa. Xe vừa sửa trở thành mốc.
2. **Phím di chuyển cả nhóm (cách C):** khi _Kéo theo_ bật và xe active nằm trong nhóm, phím
   WASD/QE của Meow ở Top/Side/Front dịch hoặc xoay **cả nhóm**, ghi trong **một** bước Ctrl+Z.
3. **Áp dụng mọi frame:** bảng có lựa chọn _Phạm vi: Frame này | Mọi frame_. _Mọi frame_ căn cả
   nhóm ở mọi frame mà mốc có mặt, dùng box của mốc ở từng frame.

## Không làm

- Các xe khác chạy theo **ngay trong lúc kéo** (cách B). Chúng chỉ nhảy theo sau khi thả chuột.
- Gộp thao tác của người label và phần kéo theo thành một bước Ctrl+Z, vì history của cvat-core
  là private. Cách A cần 2 lần Ctrl+Z; cách C chỉ cần 1.
- Phím tắt mới cho _Kéo theo_ hoặc _Mọi frame_.

## Các cách đã cân nhắc

- **A. Kéo theo sau khi CVAT lưu** (đã chọn): chạy với mọi cách sửa, không đụng phần kéo thả của
  CVAT, nhưng cần 2 lần Ctrl+Z.
- **B. Chạy theo trong lúc kéo:** phải can thiệp sâu vào phần kéo thả của Canvas3d, dễ hỏng. Loại.
- **C. Phím di chuyển cả nhóm** (đã chọn, kèm A): chỉ 1 lần Ctrl+Z, chỉ áp cho phím WASD/QE của Meow.

## Thiết kế

### A — Phát hiện người label vừa sửa một xe trong nhóm

Module thuần `static-follow.ts`, class `FollowWatcher`. page-bridge gọi `observe(snapshot)` ở mỗi
lần Redux đổi, với snapshot gồm `frame`, `jobId`, `states` (Redux `annotations.states`), `undo`,
`redo` (độ dài `annotations.history.undo` / `.redo`) và `members` (clientID của nhóm).

Quy tắc:

- Frame hoặc job đổi, Meow đang ghi (`runner.isBusy`), hoặc _Kéo theo_ tắt → chụp lại baseline,
  không làm gì.
- **Chỉ coi là thao tác mới** khi `undo > undo_baseline` và `redo === 0` và `redo_baseline === 0`.
  - Ctrl+Z làm `undo` giảm → bỏ qua.
  - Redo làm `redo` giảm → bỏ qua.
  - Trường hợp mơ hồ (`redo_baseline > 0`) → bỏ qua. Chọn phía an toàn: người label chỉ cần kéo lại.
- So box của từng xe trong nhóm với baseline (lệch > 1e-6):
  - đúng **một** xe đổi và kích thước lệch ≤ 10% → kích hoạt kéo theo với xe đó làm mốc;
  - một xe đổi kích thước > 10% → toast _"Đã đổi kích thước #id; không kéo theo"_;
  - từ hai xe trở lên đổi cùng lúc (thao tác nhóm của CVAT, của Meow) → bỏ qua.
- Sau mỗi lần `observe`, luôn chụp lại baseline.

Khi kích hoạt: chạy `static-align` với mốc là xe vừa sửa. Mọi kiểm tra cũ giữ nguyên (lật hướng,
label, khoá, outside, Review). Toast: _"Đã kéo theo N xe theo #id (Ctrl+Z 2 lần để hoàn tác cả
thao tác của bạn)"_.

### C — WASD/QE di chuyển cả nhóm

`page-bridge` nhận `commitPoints(clientID, points)` từ `OrthoCuboidEditor`. Khi _Kéo theo_ bật và
`clientID` nằm trong nhóm, gọi `MultiObjectRunner.runGroupMove(clientID, points)` thay cho
`commitCuboidPoints`:

- Lập kế hoạch như `planAlign`, nhưng mốc dùng `points` mới.
- Ghi mốc (box mới) **cùng** các xe khác trong **một** lần `writeStatesAtFrame` (saveStates), tức
  là một bước Ctrl+Z.
- Lỗi lập kế hoạch (mốc lật, label lệch, …) → vẫn ghi riêng mốc qua `commitCuboidPoints` như cũ,
  và toast lý do không kéo theo.
- Watcher thấy từ hai xe trở lên đổi cùng lúc nên không kích hoạt thêm lần nữa.

### Mọi frame

- Phạm vi: mọi frame trong `[job.startFrame, job.stopFrame]` mà mốc có mặt và không outside, tối đa
  `MAX_MULTI_FRAME_WRITES` (2000) frame.
- Ở từng frame:
  - đọc `readFrameStates(job, f)`;
  - `planAlign(list, anchor_f, states_f, [anchor_{f−1}, anchor_{f+1}])`, dùng chính các frame vừa
    đọc làm frame kề;
  - lỗi (mốc lật, đổi kích thước) → bỏ frame đó và đếm lại;
  - ghi bằng `writeStatesAtFrame(..., { pinNeighbors: false })`.
- Mỗi frame là một bước Ctrl+Z. Trước khi chạy, bảng hỏi xác nhận ngay trên bảng: _"Căn N frame?
  Hoàn tác cần tối đa N lần Ctrl+Z"_ với hai nút [Căn N frame] [Huỷ].
- Toast cuối: số frame đã căn, số frame bị bỏ (kèm lý do), số lần Ctrl+Z.
- Alt+M luôn chỉ áp cho _Frame này_, để phím tắt không bao giờ ghi hàng loạt frame.

### UI bảng ⚓ Đứng yên

- Thêm công tắc **🔗 Kéo theo** (mặc định tắt). Lưu theo người dùng ở `meow.staticList.v1.ui`.
  Khi bật, bảng có viền màu nhấn để dễ nhận biết.
- Thêm nút chọn **Phạm vi: Frame này | Mọi frame** (mặc định _Frame này_, không lưu). Nút **Căn**
  làm theo phạm vi đang chọn; với _Mọi frame_ thì hiện bước xác nhận.
- Đổi tên menu cho khớp cách người label nghĩ: _Tạo danh sách_ → **Ràng buộc nhóm (frame này)**,
  _Thêm / cập nhật_ → **Thêm vào nhóm**.

## Ràng buộc

- Không đổi `cvat-annotation-write.ts` và `OrthoCuboidEditor`. Chỉ chặn ở `commitPoints` trong
  page-bridge.
- Watcher không cấp phát gì khi _Kéo theo_ tắt hoặc nhóm rỗng: kiểm tra sớm rồi trả về.
- So sánh box chỉ dùng 9 số đầu, chỉ cho các xe trong nhóm (≤ 300).

## Quyết định của mình (chưa được xác nhận)

- _Mọi frame_ dùng box của mốc ở từng frame (pre-label hoặc box đã sửa). Frame nào mốc lệch thì cả
  nhóm lệch theo ở frame đó, nên hãy chọn mốc là xe có pre-label bám tốt nhất.
- _Kéo theo_ mặc định tắt; _Phạm vi_ mặc định _Frame này_.
- Trường hợp undo/redo mơ hồ thì không kéo theo.
- Đổi tên hai mục menu như trên.
