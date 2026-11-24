// Indonesian evaluation prompts exercise retrieval against unchanged English SOPs.
export const INDONESIAN_RETRIEVAL_CASES = [
  { id: "id-regular-cleaning", userId: 2, role: "cleaner", query: "Urutan membersihkan ruangan yang benar bagaimana?", source: "Regular Cleaning SOP", fact: "Work from cleaner areas to dirtier areas" },
  { id: "id-lost-property", userId: 2, role: "cleaner", query: "Siapa yang mengurus pengembalian barang tamu yang tertinggal?", source: "Lost and Found SOP", fact: "Only the Admin may arrange the return" },
  { id: "id-damage-report", userId: 2, role: "cleaner", query: "Apa saja yang harus dicatat saat melaporkan barang rusak?", source: "Broken Items and Damage Reporting SOP", fact: "Record the property reference, discovery time, location, description and photos" },
  { id: "id-delayed-access", userId: 2, role: "cleaner", query: "Kunci tidak berfungsi dan saya tidak bisa masuk. Boleh paksa buka pintu?", source: "Delayed Access SOP", fact: "Do not force entry or bypass a lock" },
  { id: "id-preferred-property", userId: 2, role: "cleaner", query: "Bagaimana memilih properti pilihan lewat asisten?", source: "Choosing Preferred Properties SOP", fact: "confirm in a separate later message" },
  { id: "id-invoice-details", userId: 2, role: "cleaner", query: "Rincian pekerjaan apa yang harus dicantumkan pada invoice?", source: "Creating an Invoice SOP", fact: "service date, property reference, description, agreed quantity or hours, rate and line total" },
  { id: "id-cloth-separation", userId: 2, role: "cleaner", query: "Lap kamar mandi boleh dipakai lagi untuk dapur?", source: "Regular Cleaning SOP", fact: "Use separate cloths for bathrooms and kitchens" },
  { id: "id-irrelevant", userId: 2, role: "cleaner", query: "Mengapa planet Neptunus mengelilingi Matahari?", status: "no_matches" },
] as const;

// Threshold calibration controls are separate from the scored evaluation questions.
export const CALIBRATION_CONTROLS = [
  "How are stars formed inside distant galaxies?",
  "Explain how to calculate the square root of a number.",
  "Who won the football world championship?",
  "Bagaimana bintang terbentuk di galaksi yang jauh?",
  "Jelaskan cara menghitung akar kuadrat sebuah bilangan.",
  "Siapa pemenang kejuaraan dunia sepak bola?",
] as const;
