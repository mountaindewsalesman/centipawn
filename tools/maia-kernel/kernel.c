// SIMD kernels for vendor/maia3/maia3.js: the heavy loops of the Maia-3 forward pass (matrix products, attention,
// GELU, norms). JS owns the memory layout and passes byte offsets. Build with ./build.sh. AGPL-3.0, like Maia-3.
#include <wasm_simd128.h>
typedef v128_t V;
#define EXPORT(n) __attribute__((export_name(#n))) void n
#define ADD wasm_f32x4_add
#define MUL wasm_f32x4_mul
#define SP wasm_f32x4_splat
#define LD(p) wasm_v128_load(p)
#define ST(p, v) wasm_v128_store(p, v)
#ifdef RELAXED
#define MADD(a, b, c) wasm_f32x4_relaxed_madd(a, b, c)
#else
#define MADD(a, b, c) ADD(MUL(a, b), c)
#endif

static inline V vexp(V x) { // Cephes expf
  x = wasm_f32x4_max(wasm_f32x4_min(x, SP(88.f)), SP(-87.f));
  V n = wasm_f32x4_nearest(MUL(x, SP(1.44269504088896341f)));
  x = MADD(n, SP(-0.693359375f), x);
  x = MADD(n, SP(2.12194440e-4f), x);
  V y = SP(1.9875691500e-4f);
  y = MADD(y, x, SP(1.3981999507e-3f));
  y = MADD(y, x, SP(8.3334519073e-3f));
  y = MADD(y, x, SP(4.1665795894e-2f));
  y = MADD(y, x, SP(1.6666665459e-1f));
  y = MADD(y, x, SP(5.0000001201e-1f));
  V z = MUL(x, x);
  y = ADD(MADD(y, z, x), SP(1.f));
  return MUL(y, wasm_i32x4_shl(wasm_i32x4_add(wasm_i32x4_trunc_sat_f32x4(n), wasm_i32x4_splat(127)), 23));
}

/** in: W [outDim, inDim]; out: panels of 8 outputs, [outDim / 8][inDim][8] (outDim and inDim divisible by 8) */
EXPORT(pack)(float *out, const float *w, int inDim, int outDim) {
  for (int o = 0; o < outDim; o += 8) for (int i = 0; i < inDim; i++) for (int k = 0; k < 8; k++) *out++ = w[(o + k) * inDim + i];
}

/** out[r, o] = sum_i x[r, i] * W[o, i] (+ bias[o]); p: W packed; rows divisible by 4 */
EXPORT(linear)(float *out, const float *x, int rows, int inDim, const float *p, const float *bias, int outDim) {
  for (int o = 0; o < outDim; o += 8, p += 8 * inDim) {
    V b0 = bias ? LD(bias + o) : SP(0), b1 = bias ? LD(bias + o + 4) : SP(0);
    for (int r = 0; r < rows; r += 4) {
      const float *x0 = x + r * inDim, *x1 = x0 + inDim, *x2 = x1 + inDim, *x3 = x2 + inDim, *w = p;
      V a0 = b0, a1 = b1, c0 = b0, c1 = b1, d0 = b0, d1 = b1, e0 = b0, e1 = b1;
      for (int i = 0; i < inDim; i++, w += 8) {
        V w0 = LD(w), w1 = LD(w + 4), v;
        v = wasm_v128_load32_splat(x0 + i); a0 = MADD(v, w0, a0); a1 = MADD(v, w1, a1);
        v = wasm_v128_load32_splat(x1 + i); c0 = MADD(v, w0, c0); c1 = MADD(v, w1, c1);
        v = wasm_v128_load32_splat(x2 + i); d0 = MADD(v, w0, d0); d1 = MADD(v, w1, d1);
        v = wasm_v128_load32_splat(x3 + i); e0 = MADD(v, w0, e0); e1 = MADD(v, w1, e1);
      }
      float *q = out + r * outDim + o;
      ST(q, a0); ST(q + 4, a1); q += outDim;
      ST(q, c0); ST(q + 4, c1); q += outDim;
      ST(q, d0); ST(q + 4, d1); q += outDim;
      ST(q, e0); ST(q + 4, e1);
    }
  }
}

/** exact GELU in place, 0.5 x (1 + erf(x / sqrt 2)), erfc from Numerical Recipes as in the JS version */
EXPORT(gelu)(float *x, int n) {
  static const float C[] = {-0.82215223f, 1.48851587f, -1.13520398f, 0.27886807f, -0.18628806f, 0.09678418f, 0.37409196f, 1.00002368f, -1.26551223f};
  for (int i = 0; i < n; i += 4) {
    V v = LD(x + i), z = MUL(wasm_f32x4_abs(v), SP(0.70710678118654752f));
    V t = wasm_f32x4_div(SP(1), MADD(z, SP(0.5f), SP(1)));
    V y = SP(0.17087277f);
    for (int k = 0; k < 9; k++) y = MADD(y, t, SP(C[k]));
    V r = MUL(t, vexp(wasm_f32x4_sub(y, MUL(z, z)))); // erfc(|z|)
    V half = MUL(v, SP(0.5f));
    V pos = MUL(half, wasm_f32x4_sub(SP(2), r)), neg = MUL(half, r);
    ST(x + i, wasm_v128_bitselect(pos, neg, wasm_f32x4_ge(v, SP(0))));
  }
}

static inline float hsum(V v) {
  v = ADD(v, wasm_i32x4_shuffle(v, v, 2, 3, 0, 1));
  return wasm_f32x4_extract_lane(ADD(v, wasm_i32x4_shuffle(v, v, 1, 0, 3, 2)), 0);
}

/** multi-head self-attention over 64 tokens with additive bias; hd (= d / heads) divisible by 4 */
EXPORT(attention)(float *out, const float *qkv, const float *bias, int d, int heads) {
  int hd = d / heads, stride = 3 * d;
  V scale = SP(1.f / __builtin_sqrtf((float)hd));
  float row[64] __attribute__((aligned(16)));
  for (int h = 0; h < heads; h++) {
    for (int i = 0; i < 64; i++, bias += 64) {
      const float *q = qkv + i * stride + h * hd;
      V max = SP(-1e30f);
      for (int j = 0; j < 64; j += 4) {
        const float *k = qkv + j * stride + d + h * hd;
        V a = SP(0), b = a, c = a, e = a;
        for (int z = 0; z < hd; z += 4) {
          V u = LD(q + z);
          a = MADD(u, LD(k + z), a); b = MADD(u, LD(k + stride + z), b);
          c = MADD(u, LD(k + 2 * stride + z), c); e = MADD(u, LD(k + 3 * stride + z), e);
        }
        V v = MADD(wasm_f32x4_make(hsum(a), hsum(b), hsum(c), hsum(e)), scale, LD(bias + j));
        ST(row + j, v);
        max = wasm_f32x4_max(max, v);
      }
      max = wasm_f32x4_max(max, wasm_i32x4_shuffle(max, max, 2, 3, 0, 1));
      max = wasm_f32x4_max(max, wasm_i32x4_shuffle(max, max, 1, 0, 3, 2));
      V sum = SP(0);
      for (int j = 0; j < 64; j += 4) { V e = vexp(wasm_f32x4_sub(LD(row + j), max)); ST(row + j, e); sum = ADD(sum, e); }
      float inv = 1.f / hsum(sum);
      float *o = out + i * d + h * hd;
      for (int z = 0; z < hd; z += 16) {
        V a = SP(0), b = a, c = a, e = a;
        const float *v = qkv + 2 * d + h * hd + z;
        for (int j = 0; j < 64; j++, v += stride) {
          V p = SP(row[j]);
          a = MADD(p, LD(v), a); b = MADD(p, LD(v + 4), b); c = MADD(p, LD(v + 8), c); e = MADD(p, LD(v + 12), e);
        }
        V s = SP(inv);
        ST(o + z, MUL(a, s)); ST(o + z + 4, MUL(b, s)); ST(o + z + 8, MUL(c, s)); ST(o + z + 12, MUL(e, s));
      }
    }
  }
}

/** x = RMSNorm(x + add) for each of the 64 rows, in place */
EXPORT(add_rms_norm)(float *x, const float *add, int d, const float *w) {
  for (int r = 0; r < 64; r++, x += d, add += d) {
    V ss = SP(0);
    for (int i = 0; i < d; i += 4) { V v = ADD(LD(x + i), LD(add + i)); ST(x + i, v); ss = MADD(v, v, ss); }
    V inv = SP(1.f / __builtin_sqrtf(hsum(ss) / d + 1.1920928955078125e-7f));
    for (int i = 0; i < d; i += 4) ST(x + i, MUL(MUL(LD(x + i), inv), LD(w + i)));
  }
}
