# Xuất bản gói 58 biển báo

Cần WebApp đang chạy, tài khoản ADMIN và môi trường Python có `requests` và `python-dotenv`. Gói dành cho hệ thống chưa có biển báo xuất bản.

## 1. Nhập bản nháp

Trong **Văn bản quy định**, lần lượt mở các tab dưới đây rồi bấm **Nhập hàng loạt**. Xem trước và xác nhận lưu nháp.

1. **Văn bản** dùng [1-van-ban.json](1-van-ban.json).
2. **Điều khoản** dùng [2-dieu-khoan.json](2-dieu-khoan.json).
3. **Biển báo** dùng [signs_app.json](../../../data/processed/signs/signs_app.json) nếu chưa nhập.

## 2. Chạy script xuất bản

Chép [publish-60.py](publish-60.py) và [2-dieu-khoan.json](2-dieu-khoan.json) vào cùng thư mục ngoài repo để log ghi ở đó. Chạy từ root repo có `.env`, dùng đường dẫn bản sao.

```powershell
python "D:/study/caoDATA-workspace/publish-60.py" --preflight
```

Lệnh kiểm tra chưa xuất bản nội dung. Chỉ chạy lại lệnh bỏ `--preflight` khi báo **đạt 58/60**, loại `IE.469-1` và `IE.469-2`. Script đính kèm PDF, xuất bản văn bản nguồn và điều khoản D47/D32 rồi xuất bản nhóm biển đã đối chiếu.

## Kiểm kết quả

Tab **Biển báo** hiển thị 58 biển đã xuất bản. Nếu script báo dừng, đọc `publish-60.log` và kiểm trạng thái trước khi thử lại.
