-- Migrasi 035: IMPOR PRODUK LEBIH CEPAT (indeks kode tanpa beda huruf besar/kecil).
--
-- Latar belakang: `import_products` (migrasi 023) mencari produk yang sudah ada dengan
--   select ... from products where upper(btrim(code)) = upper(kode_dari_file)
-- Indeks unik pada kolom `code` TIDAK bisa dipakai untuk pencarian berekspresi seperti itu,
-- sehingga setiap baris memindai seluruh tabel products. Untuk file ±34.000 baris, total kerja
-- menjadi ratusan juta pembandingan -> server kehabisan waktu ("canceling statement due to
-- statement timeout") dan impor gagal walau datanya benar.
--
-- Indeks ekspresi di bawah membuat pencarian itu instan. Tidak mengubah data maupun aturan:
-- validasi, hak akses, harga, stok, dan harga beli tetap seperti migrasi 023.
-- Aman diulang.

create index if not exists products_code_key_idx on products (upper(btrim(code)));
