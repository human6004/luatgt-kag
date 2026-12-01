# Kiểm thử hệ thống cho vai trò User

`runner/webapp-e2e.mjs` chạy 15 ca mục 4.2 bằng Playwright Chromium. Runner ghi bảng 3 cột và số liệu tổng hợp vào `output/` dưới dạng Markdown và JSON. Mã thoát `1` nghĩa là có ca không đạt hoặc bị chặn. Mỗi lần chạy tạo báo cáo có tên theo thời điểm bắt đầu. Xem [kết quả kiểm thử lại](output/ket-qua-kiem-thu-lai-muc-4.2.md) và [kết quả trước khi sửa](output/ket-qua-muc-4.2.md).

## Môi trường thực thi

- `CHAT-01` đến `CHAT-03` dùng WebApp tích hợp và KAG thật. Có thể dùng một tài khoản User chuyên dùng đã có hội thoại P.102 để chuẩn bị ca trích dẫn và lịch sử.
- Các ca `SIGN`, `PRACTICE` và `EXAM` có thể dùng WebApp fixture riêng. `runner/fixture.compose.yml` sử dụng image WebApp có sẵn, cổng localhost `18081`, cơ sở dữ liệu và Redis riêng. `runner/seed-learning.mjs` chuẩn bị dữ liệu bằng tài khoản bootstrap của fixture. Tài khoản này chỉ tạo dữ liệu. Các thao tác được đánh giá trên Chromium sử dụng vai trò `USER`.
- `CHAT-04` và `CHAT-05` dùng `runner/kag-controlled.mjs` cùng WebApp fixture. Dịch vụ này chỉ tạo phản hồi tổng hợp cho backend fixture và yêu cầu token riêng. Điểm điều khiển chỉ nhận kết nối loopback. Nó không gọi KAG thật hoặc provider.

## Chạy

Chạy các lệnh từ thư mục gốc repository. Cần Node.js có Playwright và Chromium tương ứng. Nếu Playwright nằm ở runtime ngoài repo, chỉ định đường dẫn package qua `PLAYWRIGHT_MODULE` và chỉ định executable nếu cần qua `E2E_CHROMIUM_PATH`.

Để bắt đầu một fixture mới, đặt ba bí mật riêng cho MySQL và WebApp trước khi chạy Compose. Giữ lại đúng các giá trị đó khi chạy lại trên volume fixture đã có. Mỗi lần khởi động dịch vụ KAG thử nghiệm dùng cùng `E2E_FIXTURE_KAG_TOKEN` với backend fixture.

```powershell
$env:E2E_FIXTURE_PASSWORD = [guid]::NewGuid().ToString('N')
$env:E2E_FIXTURE_ROOT_PASSWORD = [guid]::NewGuid().ToString('N')
$env:E2E_FIXTURE_JWT_SECRET = [guid]::NewGuid().ToString('N') + [guid]::NewGuid().ToString('N')
$env:E2E_FIXTURE_KAG_TOKEN = [guid]::NewGuid().ToString('N') + [guid]::NewGuid().ToString('N')
$env:E2E_KAG_PROXY_HOST = '0.0.0.0'
$kag = Start-Process node -ArgumentList 'experiment/runner/kag-controlled.mjs' -WindowStyle Hidden -PassThru
try {
    docker compose -f experiment/runner/fixture.compose.yml up -d --no-build --pull never
    if ($LASTEXITCODE -ne 0) { throw 'Không khởi động được WebApp fixture.' }
    $deadline = [DateTime]::UtcNow.AddSeconds(90)
    do {
        try {
            $status = (Invoke-WebRequest 'http://127.0.0.1:18081/api/auth/me' -TimeoutSec 3 -SkipHttpErrorCheck).StatusCode
        } catch { $status = 0 }
        if ($status -eq 401) { break }
        Start-Sleep -Seconds 2
    } while ([DateTime]::UtcNow -lt $deadline)
    if ($status -ne 401) { throw 'API WebApp fixture chưa sẵn sàng.' }
    node experiment/runner/seed-learning.mjs
    if ($LASTEXITCODE -ne 0) { throw 'Không chuẩn bị được dữ liệu thử.' }
    $env:E2E_LEARNING_BASE_URL = 'http://127.0.0.1:18081'
    $env:E2E_CONTROLLED_BASE_URL = 'http://127.0.0.1:18081'
    $env:E2E_KAG_CONTROL_URL = 'http://127.0.0.1:18887'
    $env:E2E_ANSWER_KEY = 'experiment/runner/learning-fixture.json'
    node experiment/runner/webapp-e2e.mjs --register
} finally {
    if (-not $kag.HasExited) { Stop-Process -Id $kag.Id }
}
```

`E2E_BASE_URL` mặc định là `http://127.0.0.1:8081`. Tùy chọn `--register` tạo tài khoản User thử nghiệm riêng trên mỗi WebApp cục bộ. Có thể truyền `E2E_EMAIL` và `E2E_PASSWORD` cho WebApp chính để dùng một tài khoản thử nghiệm hiện hữu. Runner không lưu mật khẩu hoặc token vào kết quả. `E2E_OUTPUT_DIR` cho phép đổi thư mục kết quả.

Nếu fixture chưa có dữ liệu hoặc chưa cấu hình dịch vụ điều khiển, runner ghi ca tương ứng là **Bị chặn**. Kết quả từ môi trường fixture và từ WebApp kết nối KAG thật được ghi rõ trong đầu báo cáo và trường `target` từng ca trong JSON.

Để kiểm riêng EXAM-04 khi API bắt đầu bài thi lỗi, có thể nạp [bài đã nộp](runner/finished-exam-fixture.sql) vào MySQL của `luatgt-e2e-fixture`. Dùng một tài khoản User mới trên cổng `18081`. Trước khi nạp, đối chiếu container có nhãn `com.docker.compose.project=luatgt-e2e-fixture` và volume `luatgt-e2e-fixture_test-mysql`. Gán `@fixture_user` trong cùng phiên MySQL bằng UUID của tài khoản. Sau đó đặt `E2E_BASE_URL=http://127.0.0.1:18081`, `E2E_EMAIL` và `E2E_PASSWORD` của tài khoản và chạy `node experiment/runner/webapp-e2e.mjs --case=EXAM-04`.
