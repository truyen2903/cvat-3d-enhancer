# Danh sách đứng yên (static list) — design

> **Đã thay thế** bởi `2026-11-30-static-follow-design.md` / `2026-11-30-static-follow.md`; code của bản này đã bị gỡ.

Ngày 2026-11-28. Thay thế mục `place-by-anchor` của
`2026-11-28-static-anchor-design.md` (PR #1, chưa merge). Trạng thái: chờ duyệt. Pre-label là **track** (bạn xác nhận):
ghép vật giữa các frame theo clientID.

## Mục đích

Job pre-label có keyframe ở mọi frame, nên không tự suy ra được "frame rõ". Người label tự chọn: ở
frame nào vật nào rõ thì đưa vật đó vào một **danh sách đứng yên** lưu theo job. Ở frame bất kỳ, chỉ
cần chỉnh đúng một vật trong danh sách (mốc) rồi bấm Căn: mọi vật khác trong danh sách được đặt lại.

## Mục tiêu

- Tạo danh sách từ nhiều cuboid ở một frame; thêm / thay / bỏ vật ở frame khác.
- Mỗi mục lưu: id, label, frame rõ, box trong _hệ danh sách_, mốc đã dùng khi thêm, số bước nối.
- Căn theo mốc A (có trong danh sách) ở frame hiện tại → một lần Ctrl+Z.
- Lưu bền qua tải lại trang, theo từng job.

## Không làm

- Áp cho dải nhiều frame (bản sau).
- Ước lượng pitch/roll của xe giữa các frame (xem "Giới hạn").
- Shape không có ID ổn định qua frame. Khi gặp shape thì bỏ qua và báo trong toast.
- Nút "Hoàn tác" trên toast (toast hiện chưa hỗ trợ nút). Bỏ nhầm thì thêm lại.

## Toán

### Biến đổi cảnh giữa hai frame (yaw-only, dịch z)

`T = (θ, t)` với `t = (tx, ty, tz)`; áp lên box `p`:

```
c'      = Rz(θ) · c + t                 (c = tâm box)
R'      = Rz(θ) · R(rx, ry, rz)         (R = eulerXYZToMatrix, như THREE 'XYZ')
rx', ry', rz' = matrixToEulerXYZ(R')
L, W, H, tail p[9…] giữ nguyên
```

Ước lượng T từ một mốc có box `M_from` (frame nguồn) và `M_to` (frame đích):

```
h(M)  = atan2(R[1][0], R[0][0])         // hướng trục trước (x cục bộ) chiếu lên mặt phẳng xy
θ     = wrapPi(h(M_to) − h(M_from))
t_xy  = c_to.xy − Rz(θ)·c_from.xy
tz    = z_to − z_from
```

Hàm: `anchorTransform(from, to): SceneTransform | null`, `applyTransform(T, box, near?): number[] | null`,
`invertTransform(T)`, `composeTransform(a, b)`.

### Sửa so với bản PR #1 (đã kiểm tra bằng số, `scratchpad/rot-check.mjs`)

| Trường hợp                          | Bản PR #1 (`rz += Δψ`, giữ rx, ry)                                                                                                      | Bản mới (nhân ma trận)                                                      |
| ----------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------- |
| Box phẳng rx = ry = 0 (đa số LiDAR) | Đúng tuyệt đối: sai 0,000000° với θ = 30°, 90°, 170°                                                                                    | Như cũ                                                                      |
| Box nghiêng rx = 3°, ry = 2°        | Hướng trục trước gần đúng (sai ≈ 0,06°) nhưng **độ nghiêng không xoay theo cảnh**: sai tổng 1,9° / 5,1° / 7,2° với θ = 30° / 90° / 170° | Đúng: R' = Rz(θ)·R                                                          |
| Chiều xoay                          | Đúng: rz tăng là quay ngược chiều kim đồng hồ, khớp với Rot(θ) của độ lệch tâm                                                          | Như cũ                                                                      |
| θ lấy từ mốc nghiêng                | `ψ_to − ψ_from` thô                                                                                                                     | Hướng trục trước chiếu lên xy: luôn bằng góc quay quanh trục z của thế giới |

### Biểu diễn góc đầu ra

`rz'` được chọn gần với `rz` hiện tại của vật nhất (`rz_cur + wrapPi(rz' − rz_cur)`), không ép về
[0, 2π). Lý do: tránh nhảy 2π giữa các keyframe liền nhau, khiến nội suy của CVAT quay vòng dài.
Comment trong code ghi đúng miền [−π, π) cho `wrapPi`.

### Danh sách

- Tạo ở frame K: `box_ds = box_K` (T = đơn vị), `hops = 0`, `via = null`.
- Thêm / thay vật Y ở frame g với mốc M (đã có trong danh sách, vừa chỉnh đúng ở g):
  `T_g→ds = anchorTransform(M_g, M_ds)`, `Y_ds = applyTransform(T_g→ds, Y_g)`, `hops = M.hops + 1`,
  `via = M.id`, `clearFrame = g`.
- Căn ở frame f với mốc A: `T = anchorTransform(A_ds, A_f)`; với mỗi P khác A:
  `P_f = applyTransform(T, P_ds, near = P_f_current)`.

## Kiểm tra hướng (heading) và an toàn

1. **Kích thước mốc** lệch > 10% so với `box_ds` → từ chối. Cách này cũng bắt được trường hợp mốc
   bị đổi quy ước L↔W (+90°), trừ khi mốc gần vuông.
2. **Mốc gần vuông** (`|L − W| / max(L, W) < 0.1`): cảnh báo trong toast vì không phát hiện được
   lỗi 90°, gợi ý chọn mốc dài.
3. **Mốc lật 180°:** bỏ ngưỡng 135° cũ, vì ở frame xa xe có thể đã quay đầu thật. Thay bằng kiểm
   tra **frame kề**: so θ_f với θ tính từ box mốc ở f−1 hoặc f+1 (pre-label). Giữa hai frame liền
   nhau xe gần như không xoay, nên lệch > 90° nghĩa là gần chắc mốc ở f bị lật. Khi đó từ chối, và
   toast gợi ý xoay mốc 180° (có sẵn lệnh flip trong track-editing).
4. **Toast** luôn ghi góc θ đã dùng và sai số ước tính `max(dist)·sin(1°)`.
5. Ghi qua `writeStatesAtFrame` (ghim f±1, một lần Ctrl+Z); huỷ nếu đổi frame giữa chừng; bỏ qua
   vật bị khoá hoặc outside; chặn workspace Review.

## Lưu trữ

- `localStorage` của trang CVAT, key `meow.staticList.v1.<jobId>`. Settings của dự án cũng nằm ở đây
  (`cvat3dEnhancerSettings`), nên không đổi ranh giới tin cậy.
- Kiểm tra hợp lệ khi đọc: số hữu hạn, đúng 9 phần tử, `L/W/H > 0`, frame là số nguyên ≥ 0. Mục
  hỏng thì bỏ. Tối đa 300 mục mỗi job, giữ 20 job gần nhất.

## UX / UI

- Menu chuột phải, nhóm mới **"Đứng yên"**: _Tạo danh sách (frame này)_, _Thêm / cập nhật vào
  danh sách_, _Bỏ khỏi danh sách_, _Căn theo mốc này_.
- Bảng **"⚓ Đứng yên"** ở góc view 3D (kéo được, thu gọn được). Mỗi dòng:
  `● #id label · rõ: frame g · gốc | qua #M ⚠n bước · [⊙ làm mốc] [✕]`.
  Thanh đầu bảng có nút `[Căn theo mốc · Alt+M]`, và menu `⋯` gồm "Chọn cả danh sách", "Xoá hết"
  (có hỏi xác nhận).
- Bỏ vật bằng ✕ thì toast báo "Đã bỏ #id"; bỏ nhầm thì thêm lại bằng _Thêm / cập nhật_.
- Dòng có ● / ○ cho biết vật có hay không có ở frame hiện tại (đọc dữ liệu cvat-core trong bộ nhớ
  mỗi khi đổi frame, không gọi server).
- Khi chưa có danh sách thì bảng ẩn. Bảng chỉ hiện trong view Perspective chính.

## Giới hạn

- Pitch/roll của xe giữa các frame không được bù. Sai số z ở vật cách mốc d mét ≈ `d·sin(Δpitch)`
  (30 m, 1° ≈ 0,5 m). Nên chọn mốc gần, và ở dốc thì cập nhật lại mốc thường hơn.
- Sai số cộng dồn theo số bước nối (`hops`); bảng hiện ⚠ khi hops ≥ 2.

## Quyết định của mình (chưa được xác nhận)

- Ngưỡng 10% kích thước, 10% độ vuông, 90° ở kiểm tra frame kề, giới hạn 300 mục / 20 job.
- Phím tắt Alt+M (cần kiểm tra trùng với phím tắt CVAT).
- Bỏ mục `place-by-anchor` và làm tiếp trên branch `feat/static-anchor`.
