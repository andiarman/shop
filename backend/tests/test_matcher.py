"""Golden-Dataset tests for 4-Layer Zero-AI Deterministic Matcher."""

import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from connectors.base import ProductCandidate  # noqa: E402
from matcher import (  # noqa: E402
    extract_specs,
    match_products_with_telemetry,
)


def _cand(cid: str, title: str, price: int, mp: str = "shopee") -> ProductCandidate:
    return ProductCandidate(
        id=cid,
        marketplace=mp,
        title=title,
        price=price,
        shop_name="Test Shop",
        shop_location="Jakarta",
        url="https://shopee.co.id/test",
    )


def test_unit_equivalence_normalization():
    """1kg == 1000g, 1.5l == 1500ml, 1tb == 1000gb."""
    assert extract_specs("Beras Pandan Wangi 1kg") == extract_specs("Beras Pandan Wangi 1000gr")
    assert extract_specs("Air Mineral 1.5L") == extract_specs("Air Mineral 1500ml")
    assert extract_specs("SSD NVMe 1TB") == extract_specs("SSD NVMe 1000GB")


def test_true_positive_reordered_title():
    """Sama-sama Anker Soundcore R50i meski urutan kata berbeda."""
    cands = [_cand("tp1", "TWS R50i Soundcore Original Garansi Resmi", 199_000)]
    matched, _, stats = match_products_with_telemetry("Anker Soundcore R50i", cands, 210_000)
    assert len(matched) == 1
    assert stats["passed"] == 1


def test_true_positive_unit_equivalence_kg_to_g():
    """Susu Bubuk 1kg cocok dengan Susu Bubuk 1000g."""
    cands = [_cand("tp2", "Susu Bubuk Full Cream 1000gr Kemasan Box", 95_000)]
    matched, _, _ = match_products_with_telemetry("Susu Bubuk Full Cream 1kg", cands, 100_000)
    assert len(matched) == 1


def test_true_positive_unit_equivalence_liter_to_ml():
    """Minyak Goreng 2L cocok dengan Minyak Goreng 2000ml."""
    cands = [_cand("tp3", "Minyak Goreng Sawit Kemasan 2000ml", 35_000)]
    matched, _, _ = match_products_with_telemetry("Minyak Goreng Sawit 2L", cands, 36_000)
    assert len(matched) == 1


def test_false_positive_softcase_rejected():
    """HP vs Softcase ditolak oleh Negative Keyword Gate."""
    cands = [_cand("fp1", "Softcase Samsung Galaxy A55 Anti Crack", 35_000)]
    matched, _, stats = match_products_with_telemetry("Samsung Galaxy A55 256GB", cands, 5_500_000)
    assert len(matched) == 0
    assert stats["dropped_anchor"] == 1


def test_false_positive_trap_in_anchor_range_rejected():
    """Aksesoris mahal yang masuk rentang harga tetap ditolak oleh Trap Gate."""
    cands = [_cand("fp2", "Charger & Kabel Original Logitech G304", 300_000)]
    matched, _, stats = match_products_with_telemetry("Logitech G304 Lightspeed", cands, 450_000)
    assert len(matched) == 0
    assert stats["dropped_trap"] == 1


def test_false_positive_storage_mismatch_128_vs_256():
    """128GB vs 256GB wajib ditolak."""
    cands = [_cand("fp3", "iPhone 15 256GB Garansi Resmi iBox", 14_500_000)]
    matched, _, stats = match_products_with_telemetry("iPhone 15 128GB", cands, 13_000_000)
    assert len(matched) == 0
    assert stats["dropped_spec"] == 1


def test_false_positive_model_variant_r50i_vs_r50i_nc():
    """Model R50i vs R50i NC (berbeda kode/varian model) wajib ditolak."""
    cands = [_cand("fp4", "Anker Soundcore R50i NC Active Noise Cancelling", 250_000)]
    matched, _, stats = match_products_with_telemetry("Anker Soundcore R50i", cands, 210_000)
    assert len(matched) == 0
    assert stats["dropped_spec"] == 1


def test_false_positive_weight_mismatch_165g_vs_380g():
    """Kopi 165g vs Kopi 380g wajib ditolak."""
    cands = [_cand("fp5", "Kopi Kapal Api Special Mix 380g", 32_000)]
    matched, _, stats = match_products_with_telemetry("Kopi Kapal Api Special Mix 165g", cands, 25_000)
    assert len(matched) == 0
    assert stats["dropped_spec"] == 1


def test_false_positive_bundle_2pcs_vs_single():
    """1 pcs vs Bundling 2 pcs wajib ditolak oleh Multi-Pack Guard."""
    cands = [_cand("fp6", "Sabun Cuci Muka 100ml Bundling 2 pcs", 55_000)]
    matched, _, stats = match_products_with_telemetry("Sabun Cuci Muka 100ml", cands, 40_000)
    assert len(matched) == 0
    assert stats["dropped_bundle"] == 1


def test_false_positive_pack_count_mismatch():
    """Paket isi 2 vs Paket isi 4 wajib ditolak."""
    cands = [_cand("fp7", "Baterai AA Alkaline Isi 4", 30_000)]
    matched, _, stats = match_products_with_telemetry("Baterai AA Alkaline Isi 2", cands, 22_000)
    assert len(matched) == 0
    assert stats["dropped_bundle"] == 1


def test_false_positive_used_second_rejected():
    """Barang bekas/second wajib ditolak."""
    cands = [_cand("fp8", "Sony WH-1000XM5 Bekas Mulus Fullset", 3_200_000)]
    matched, _, stats = match_products_with_telemetry("Sony WH-1000XM5", cands, 4_500_000)
    assert len(matched) == 0
    assert stats["dropped_trap"] == 1


def test_false_positive_dp_preorder_rejected():
    """Produk DP / Down Payment wajib ditolak."""
    cands = [_cand("fp9", "DP Preorder Nintendo Switch OLED", 2_500_000)]
    matched, _, stats = match_products_with_telemetry("Nintendo Switch OLED", cands, 4_200_000)
    assert len(matched) == 0
    assert stats["dropped_trap"] == 1


def test_false_positive_unrelated_product_fuzzy_rejected():
    """Produk berbeda jauh secara teks ditolak oleh Fuzzy Scoring."""
    cands = [_cand("fp10", "Keyboard Mechanical Wireless RGB Blue Switch", 450_000)]
    matched, _, stats = match_products_with_telemetry("Mouse Gaming Logitech G304", cands, 450_000)
    assert len(matched) == 0
    assert stats["dropped_fuzzy"] == 1


def test_telemetry_counts_mixed_batch():
    """Audit telemetry filter_stats akurat untuk batch campuran."""
    cands = [
        _cand("ok1", "Logitech G304 Lightspeed Wireless Mouse", 440_000),
        _cand("trap_price", "Mousepad Gaming Murah", 20_000),
        _cand("trap_kw", "Cover Silicone Logitech G304", 350_000),
        _cand("wrong_model", "Logitech G502 Lightspeed", 480_000),
    ]
    matched, anchor, stats = match_products_with_telemetry("Logitech G304 Lightspeed", cands, 460_000)
    assert anchor == 460_000
    assert len(matched) == 1
    assert stats["raw"] == 4
    assert stats["dropped_anchor"] == 1
    assert stats["dropped_trap"] == 1
    assert stats["dropped_spec"] == 1
    assert stats["passed"] == 1
