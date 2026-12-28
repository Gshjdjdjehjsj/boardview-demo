/* SPDX-License-Identifier: AGPL-3.0-only
 * Fixed view board memory. Freestanding C, no heap allocations after init.
 * Layout is RGBA in a browser and BGRA for OpenCV. The operations are R/B symmetric.
 */
typedef unsigned char u8;
typedef unsigned int u32;
typedef struct {
  int lost_at; // negative = no possible erasure
  int shift, mean, ratio, moved, level, field;
  u8 person, adjacent, hide, wide;
  u8 valid, cool, dirty, revisit;
  u8 live, still, dense, ceiling, bright, dim;
  u8 held; // Local change has not yet been resolved.
} Cell;
enum { ORIGINAL, RELAXED, SYMMETRIC, TEMPORAL };
enum { UNKNOWN=1, WIDE=2, BLOCKED=4, RECHECK=8, ADD=16, ERASE=32, WRITTEN=64, REMOVED=128 };
static int policy, left, top, right, bottom, write_ms, erase_ms, previous_ms, polarity;
static int cut_since, resets;
static u8 *states;
// v1 record: event direction, changed %, contrast, stroke span,
// mask age, time since local motion, and brightness variation.
enum { UPDATE_FEATURES = 7 };
static u8 *training_records;
static float update_weights[UPDATE_FEATURES], update_bias;
static int learned_update, learned_rejections;
// Signed (first observation in media milliseconds + 1). Zero means no evidence.
static int *candidate;
extern unsigned char __heap_base;
static int W, H, S, X, Y, N, F, mask_ms, ask_ms, known, visited, uncertain, warning, prev_big, lag,
    people, calibrations, calibrated_at, last_person, peak_hold;
static u32 *refboard, *paper;
static int paper_seeded;
static u32 *img, *mem, *anchor, *old;
static u8 *mask;
static u32 *clean, *preview, *tiny;
static int focusX, focusY, focusN;
static Cell *cells;
static int lo(int a, int b) { return a < b ? a : b; }
static int hi(int a, int b) { return a > b ? a : b; }
static int absval(int a) { return a < 0 ? -a : a; }
static int green(u32 v) { return (v >> 8) & 255; }
static int vdiff(u32 v, u32 b, int shift) {
  int dr = absval((int)(v & 255) - (int)(b & 255) - shift);
  int dg = absval(green(v) - green(b) - shift);
  int db = absval((int)((v >> 16) & 255) - (int)((b >> 16) & 255) - shift);
  return hi(dr, hi(dg, db));
}
static void grow(int x, int y, int kind) {
  for (int yy = hi(0, y - 1); yy <= lo(Y - 1, y + 1); yy++)
    for (int xx = hi(0, x - 1); xx <= lo(X - 1, x + 1); xx++) {
      Cell *p = cells + yy * X + xx;
      if (kind == 0)
        p->wide = 1;
      else if (kind == 1)
        p->dirty = 1;
      else
        p->adjacent = 1;
    }
}
static int avg(int x, int y, int field) {
  int v = 0, n = 0;
  for (int yy = hi(0, y - 1); yy <= lo(Y - 1, y + 1); yy++)
    for (int xx = hi(0, x - 1); xx <= lo(X - 1, x + 1); xx++) {
      Cell *p = cells + yy * X + xx;
      v += field == 0 ? p->ratio : field == 1 ? p->shift : p->mean;
      n++;
    }
  return (v + (v < 0 ? -n / 2 : n / 2)) / n;
}
__attribute__((export_name("init"))) int init(int w, int h) {
  if (w < 2 || h < 2 || w > 4096 || h > 4096 || w * h > 8847360)
    return 0;
  refboard = (u32 *)0;
  paper_seeded = 0;
  W = w;
  H = h;
  N = w * h;
  S = hi(4, 2 * ((hi(w, h) + 128) / 256));
  X = (W + S - 1) / S;
  Y = (H + S - 1) / S;
  u32 addr = ((u32)&__heap_base + 15u) & ~15u;
  img = (u32 *)addr;
  mem = img + N;
  anchor = mem + N;
  old = anchor + N;
  clean = old + N;
  preview = clean + N;
  tiny = preview + N;
  mask = (u8 *)(tiny + X * Y);
  focusX = focusY = focusN = 0;
  cells = (Cell *)(((u32)(mask + N) + 15u) & ~15u);
  states = (u8 *)(cells + X * Y);
  candidate = (int *)(((u32)(states + X * Y) + 3u) & ~3u);
  int pages = ((u32)(candidate + N) + 65535u) >> 16;
  int need = pages - (int)__builtin_wasm_memory_size(0);
  if (need > 0 && __builtin_wasm_memory_grow(0, need) == (u32)-1)
    return 0;
  for (int b = 0; b < X * Y; b++) {
    u8 *a = (u8 *)(cells + b);
    for (int i = 0; i < (int)sizeof(Cell); i++)
      a[i] = 0;
    cells[b].lost_at = -1;
    states[b] = UNKNOWN;
  }
  policy = ORIGINAL;
  polarity = 1;
  previous_ms = 0;
  cut_since = -1;
  resets = 0;
  training_records = (u8 *)0;
  learned_update = learned_rejections = 0;
  lag = F = known = visited = uncertain = warning = prev_big = people = calibrations = peak_hold = 0;
  calibrated_at = last_person = -10000;
  mask_ms = ask_ms = -100000;
  return 1;
}
__attribute__((export_name("train_records"))) u32 train_records(void) {
  if (F || refboard || policy != TEMPORAL) return 0;
  u8 *records = (u8 *)(candidate + N);
  int pages = ((u32)(records + N * UPDATE_FEATURES) + 65535u) >> 16;
  int need = pages - (int)__builtin_wasm_memory_size(0);
  if (need > 0 && __builtin_wasm_memory_grow(0, need) == (u32)-1) return 0;
  training_records = records;
  return (u32)records;
}
__attribute__((export_name("update_features"))) int update_features(void) { return UPDATE_FEATURES; }
__attribute__((export_name("update_model"))) int update_model(float bias, float w0, float w1, float w2,
                                                               float w3, float w4, float w5, float w6) {
  if (F || refboard || policy != TEMPORAL) return 0;
  update_bias = bias;
  update_weights[0] = w0;
  update_weights[1] = w1;
  update_weights[2] = w2;
  update_weights[3] = w3;
  update_weights[4] = w4;
  update_weights[5] = w5;
  update_weights[6] = w6;
  learned_update = 1;
  return 1;
}
__attribute__((export_name("update_rejections"))) int update_rejections(void) { return learned_rejections; }
__attribute__((export_name("configure"))) int configure(int mode, int x, int y, int w, int h,
                                                      int add_delay, int erase_delay) {
  if (F || mode < ORIGINAL || mode > TEMPORAL || x < 0 || y < 0 || w <= 0 || h <= 0 ||
      x > W - w || y > H - h || add_delay < 1 || erase_delay < 1)
    return 0;
  policy = mode;
  left = x;
  top = y;
  right = x + w;
  bottom = y + h;
  write_ms = add_delay;
  erase_ms = mode == SYMMETRIC ? add_delay : erase_delay;
  if (mode >= SYMMETRIC)
    for (int i = 0; i < N; i++) candidate[i] = 0;
  return 1;
}
__attribute__((export_name("state_ptr"))) u32 state_ptr(void) { return (u32)states; }
__attribute__((export_name("cell_size"))) int cell_size(void) { return S; }
__attribute__((export_name("resets"))) int reset_count(void) { return resets; }
__attribute__((export_name("input_ptr"))) u32 input_ptr(void) { return (u32)img; }
__attribute__((export_name("mask_ptr"))) u32 mask_ptr(void) { return (u32)mask; }
__attribute__((export_name("output_ptr"))) u32 output_ptr(void) { return (u32)clean; }
__attribute__((export_name("visit_permille"))) int visit_permille(void) {
  return visited * 1000 / (X * Y);
}
__attribute__((export_name("known_permille"))) int known_permille(void) {
  return known * 1000 / (X * Y);
}
__attribute__((export_name("warn"))) int warn(void) { return warning; }
__attribute__((export_name("pending"))) int pending(void) { return uncertain; }
// Browser only. A time allowance for a delayed segmentation message is safe
// on tiles that have not moved since the frame sent to the network.
__attribute__((export_name("mask_delay"))) void mask_delay(int ms) { lag = hi(0, lo(ms, 1400)); }
__attribute__((export_name("set_mask"))) void set_mask(int ms) {
  if (ms < mask_ms)
    return;
  mask_ms = ask_ms = ms;
  people = 0;
  for (int b = 0; b < X * Y; b++) {
    cells[b].person = 0;
    cells[b].adjacent = 0;
  }
  for (int y = 0; y < H; y += 2)
    for (int x = 0; x < W; x += 2)
      if (mask[y * W + x])
        cells[(y / S) * X + x / S].person = 1;
  for (int y = 0, b = 0; y < Y; y++)
    for (int x = 0; x < X; x++, b++)
      if (cells[b].person) {
        people++;
        grow(x, y, 2);
      }
  if (people)
    last_person = ms;
}
__attribute__((export_name("calibrations"))) int checks(void) { return calibrations; }
static void initial(void) {
  for (int y = 0, b = 0; y < Y; y++)
    for (int x = 0; x < X; x++, b++) {
      Cell *p = cells + b;
      p->valid = !p->adjacent;
      p->ceiling = 0;
      states[b] = p->valid ? 0 : UNKNOWN | BLOCKED;
      known += p->valid;
      for (int v = y * S; v < lo(H, (y + 1) * S); v++)
        for (int u = x * S; u < lo(W, (x + 1) * S); u++) {
          int i = v * W + u;
          old[i] = img[i];
          if (p->valid) p->ceiling = hi(p->ceiling, green(img[i]));
          clean[i] = mem[i] = anchor[i] =
              p->valid ? img[i] : ((u + v) % 15 < 3 ? 0xffa8adab : 0xffc1c6c4);
        }
    }
  F = 1;
  visited = X * Y;
}
/* Publish narrow coloured marks separately. A visible stroke can pass
   through a frozen tile. It never unlocks that tile or authorizes erasure. */
__attribute__((export_name("pen_x"))) int pen_x(void) { return focusX; }
__attribute__((export_name("pen_y"))) int pen_y(void) { return focusY; }
__attribute__((export_name("pen_n"))) int pen_n(void) { return focusN; }
static int bg(int i, int base) { return green(img[i]) > base - 34 && vdiff(img[i], anchor[i], 0) < 52; }
static int surroundings(int i, int r, int q, int base) {
  int good = 0;
  for (int k = 0; k < 4; k++) {
    int d = k == 0 ? r : k == 1 ? r * W : k == 2 ? q * (W - 1) : q * (W + 1);
    good += bg(i + d, base) + bg(i - d, base);
  }
  return good;
}
static void publish(int enabled) {
  int r = hi(4, (S * 8 + 5) / 10), q = hi(3, (S * 6 + 5) / 10), edge = r + 1;
  int best = 0, bx = 0, by = 0;
  for (int y = 0, b = 0; y < Y; y++)
    for (int x = 0; x < X; x++, b++) {
      Cell *p = cells + b;
      int x0 = x * S, x1 = lo(W, (x + 1) * S);
      int y0 = y * S, y1 = lo(H, (y + 1) * S), n = 0;
      int check = enabled && !p->held && p->valid && p->dirty && p->ratio > 0 && x0 >= edge && x1 <= W - edge &&
                  y0 >= edge && y1 <= H - edge;
      if (!check) {
        for (int j = y0; j < y1; j++)
          for (int i = j * W + x0, end = j * W + x1; i < end; i++)
            clean[i] = mem[i];
        continue;
      }
      for (int j = y0; j < y1; j++)
        for (int i = j * W + x0, end = j * W + x1; i < end; i++) {
          u32 a = img[i], z = mem[i], h = anchor[i], last = clean[i];
          clean[i] = z;
          int base = green(h), g = green(a), s = hi((int)(a & 255), (int)((a >> 16) & 255)),
              u = lo((int)(a & 255), (int)((a >> 16) & 255));
          int hue = s - hi(g, u), ref = hi((int)(h & 255), (int)((h >> 16) & 255)) - base;
          if (base < 96 || s < base - 34 || s < 81 || u - g < -6 || u - g > 23 || hue < 29 ||
              hue - ref < 12)
            continue;
          int d = hi(2, r / 2), bad = 0;
          for (int v = -2; v <= 2; v++)
            for (int u = -2; u <= 2; u++) {
              u32 other = img[i + d * (v * W + u)];
              bad += green(other) < base - 46 &&
                     hi((int)(other & 255), (int)((other >> 16) & 255)) < base - 30;
            }
          if (bad >= 3 || (vdiff(a, old[i], 0) > 29 && s < base + 5))
            continue;
          int support = surroundings(i, r, q, base);
          if (support < 4 || (bad >= 2 && vdiff(a, old[i], 0) > 27))
            continue;
          int inner = surroundings(i, d, hi(1, q / 2), base);
          if (g < base - 30 && inner < 3)
            continue;
          if (s < base - 7 && inner < 4 && support < 6)
            continue;
          if (s < base && green(old[i]) < g - 15)
            continue;
          n += vdiff(last, a, 0) > 26;
          clean[i] = a;
        }
      if (n > best) {
        best = n;
        bx = x * S + S / 2;
        by = y * S + S / 2;
      }
    }
  focusN = best;
  focusX = bx;
  focusY = by;
}

// Look beyond the grid boundary for board-coloured pixels on both sides of
// a stroke. The combined span limits line width and rejects solid objects.
static int stroke(const u32 *image, int x, int y, int paper) {
  int center = green(image[y * W + x]);
  if (polarity * (paper - center) < 32) return 0;
  for (int axis = 0; axis < 2; axis++) {
    int step = axis ? W : 1;
    int low = axis ? y - top : x - left;
    int high = axis ? bottom - y - 1 : right - x - 1;
    const u32 *pixel = image + y * W + x;
    int limit = 3 * S + 1, a = 1;
    for (; a <= lo(low, limit); a++)
      if (absval(green(pixel[-a * step]) - paper) <= 22) break;
    if (a > low) continue;
    for (int b = 1; b <= lo(high, limit - a); b++)
      if (absval(green(pixel[b * step]) - paper) <= 22) return a + b;
  }
  return 0;
}

// A one-pixel displacement of a high-contrast boundary can otherwise look
// like erasing a line and rewriting it immediately next to itself.
static int shifted_edge(int x, int y, int i) {
  if (x <= left || y <= top || x + 1 >= right || y + 1 >= bottom) return 0;
  for (int axis = 0; axis < 2; axis++) {
    int stride = axis ? W : 1;
    for (int d = -stride; d <= stride; d += 2 * stride)
      if (vdiff(img[i], mem[i + d], 0) <= 15 && vdiff(mem[i], img[i - d], 0) <= 15 &&
          vdiff(mem[i], mem[i - d], 0) <= 15)
        return 1;
  }
  return 0;
}

// Resolve only tiles locked by wide-area change. Never use a mask captured
// before local motion, even if the detector returned it in the current frame.
static int review_tile(int x, int y, int ms, int scene, int light) {
  int b = y * X + x;
  Cell *p = cells + b;
  int fresh = mask_ms >= p->moved && ms - mask_ms <= 1100 + lag;
  int visible = fresh && !scene && !p->adjacent && p->still;
  int restart = ms <= previous_ms || ms - previous_ms > 250;
  int request = !fresh && !scene && p->still >= 2 && p->ratio >= 10;
  int pending = 0, flags = 0;
  int x0 = hi(left, x * S), x1 = lo(right, (x + 1) * S);
  int y0 = hi(top, y * S), y1 = lo(bottom, (y + 1) * S);
  if (!visible && !p->held) {
    // No pending pixel evidence to invalidate. Keep moving regions cheap.
    p->held = p->ratio > 0;
    p->lost_at = -1;
    states[b] |= BLOCKED;
    uncertain += p->held;
    return request;
  }
  // The local brightness estimate can include strokes. Bound its influence.
  light = hi(-12, lo(12, light));
  for (int row = y0; row < y1; row++)
    for (int col = x0; col < x1; col++) {
      int i = row * W + col;
      int since = candidate[i];
      candidate[i] = 0;
      if (vdiff(img[i], mem[i], 0) <= 25) continue;
      if (!visible || vdiff(img[i], old[i], 0) > 18) {
        pending = 1;
        continue;
      }
      int before = green(mem[i]) + light, after = green(img[i]);
      int add = polarity * (before - after) > 0;
      if (shifted_edge(col, row, i)) continue;
      int span = stroke(add ? img : mem, col, row, add ? before : after - light);
      if (!span) {
        // Ambiguous structure (including a solid foreground) cannot authorize a copy.
        pending = 1;
        continue;
      }
      int erase = !add, direction = add ? 1 : -1;
      if (restart || direction * since <= 0) since = direction * (ms + 1);
      int start = absval(since) - 1;
      int needs_mask = policy == TEMPORAL && erase && mask_ms < start;
      if (needs_mask) request = 1;
      if (needs_mask || ms - start < (add ? write_ms : erase_ms)) {
        candidate[i] = since;
        pending = 1;
        flags |= add ? ADD : ERASE;
        continue;
      }
      if (training_records || learned_update) {
        // The first byte doubles as a presence marker. Use the same exact
        // quantized features during collection and inference.
        u8 values[UPDATE_FEATURES] = {
          add ? 1 : 2, p->ratio * 255 / 100, lo(255, absval(before - after)),
          span * 255 / (3 * S + 1),
          lo(1200, hi(0, ms - mask_ms)) * 255 / 1200,
          lo(2000, hi(0, ms - p->moved)) * 255 / 2000,
          lo(255, absval(p->shift) * 8)
        };
        if (training_records)
          for (int k = 0; k < UPDATE_FEATURES; k++)
            training_records[i * UPDATE_FEATURES + k] = values[k];
        if (learned_update) {
          float logit = update_bias;
          for (int k = 0; k < UPDATE_FEATURES; k++) {
            float feature = k == 0 ? values[k] - 1 : values[k] / 255.0f;
            logit += update_weights[k] * feature;
          }
          if (logit < 0) {
            if (learned_rejections < 2147483647) learned_rejections++;
            // Retain the rule's accumulated evidence for another visible frame.
            candidate[i] = since;
            pending = 1;
            flags |= add ? ADD : ERASE;
            continue;
          }
        }
      }
      anchor[i] = mem[i] = img[i];
      flags |= add ? WRITTEN : REMOVED;
    }
  p->held = pending;
  p->lost_at = -1;
  p->revisit = 2;
  p->cool = 0;
  states[b] |= flags | (pending ? BLOCKED : 0) | (visible ? RECHECK : 0);
  uncertain += pending;
  visited++;
  return request && pending;
}

// An occupied tile can stay locked indefinitely if we try to reconstruct
// an entire exposed board from just high-contrast stroke pixels. Once the
// local surface is verified, resample it in full colour, including subpixel
// edges, weak ink and background. Never authorize through a moving mask,
// a solid object, an erasure in progress or a pending camera cut.
static int resample(int x, int y, int b, int ms, int age) {
  Cell *p = cells + b;
  if (p->adjacent || mask_ms < p->moved || age > 1100 + lag ||
      p->still < 2 || ms - p->moved < write_ms || p->lost_at >= 0)
    return 0;
  // Thin strokes can occupy a whole cell at low resolution. Reject groups
  // of newly dense cells instead of deciding on one letter at a time.
  int dense = 0;
  for (int v = hi(0,y-1); v <= lo(Y-1,y+1); ++v)
    for (int u = hi(0,x-1); u <= lo(X-1,x+1); ++u)
      dense += cells[v * X + u].dense;
  if (dense) return 0;
  // Re-exposure to a brighter board may also be an erasure. Require
  // the slower confirmation and a mask taken after the first observation.
  if ((p->ratio || p->held) && (ms - p->moved < erase_ms || mask_ms <= p->moved + 40))
    return 0;
  int xe = lo(W, (x + 1) * S), ye = lo(H, (y + 1) * S);
  for (int v = y * S; v < ye; v++)
    for (int i = v * W + x * S, end = v * W + xe; i < end; i++) {
      // Invalidate all partial stroke decisions on the replaced surface.
      candidate[i] = 0;
      mem[i] = anchor[i] = img[i];
    }
  if (p->held || p->wide || p->cool || p->ratio) states[b] |= RECHECK;
  p->ceiling = hi(p->ceiling, p->bright);
  p->held = p->live = p->cool = p->revisit = 0;
  return 1;
}

// Illumination can change between two observations of the same bare board.
// Match the paper level inside a hold to the reliable surface around it.
// Solve for a scalar offset only. No spatial filtering of the image, no
// changes to visible tiles or to the evidence used to verify the next frame.
static int channel(int c) { return hi(0, lo(255, c)); }
static void match_light(void) {
  if (policy != TEMPORAL || training_records || learned_update || polarity < 0 ||
      !people || S < 6 || warning) return;
  // preview is scratch until compose(). Collect only positions on the board
  // with a trustworthy, light paper estimate. Exclude rails, unobserved
  // areas and dark/highly textured surfaces from the boundary conditions.
  int count = 0;
  for (int y = 0, b = 0; y < Y; ++y)
    for (int x = 0; x < X; ++x, ++b) {
      Cell *p = cells + b;
      p->level = p->field = 0;
      if (!p->valid || x*S < left || y*S < top ||
          (x+1)*S > right || (y+1)*S > bottom) continue;
      int high = 0, low = 255, sum = 0, n = 0;
      for (int v = y*S; v < (y+1)*S; v+=2)
        for (int i = v*W+x*S, end = i+S; i < end; i+=2) {
          int a = green(clean[i]);
          high = hi(high, a);
          low = lo(low, a);
          sum += a;
          n++;
        }
      if (high < 116 || high - low > 112 || high*n - sum > 24*n) continue;
      // Keep the fine ink out of the estimate of paper reflectance.
      if (high - low > 8) {
        sum = n = 0;
        for (int v = y*S; v < (y+1)*S; v+=2)
          for (int i = v*W+x*S, end = i+S; i < end; i+=2) {
            int a = green(clean[i]);
            if (a >= high-8) { sum += a; ++n; }
          }
      }
      p->field = p->level = (sum*16 + n/2) / n;
      // Dilation protects the estimate, but is not itself evidence that
      // measured ink in an adjacent cell has disappeared from view.
      if ((p->adjacent || (states[b] & BLOCKED)) &&
          (p->person || p->ratio || p->dim || p->held)) preview[count++] = b;
    }
  // A stroke can occupy every sample in a cell. If brighter paper is
  // present on opposing sides, use it as the illuminant, never the stroke.
  // Read the original field in this pass to keep the test order invariant.
  for (int b = 0; b < X*Y; ++b) {
    Cell *p = cells + b;
    if (!p->level) continue;
    int x = b % X, cross = 0;
    if (x > 0 && x+1 < X) cross = lo(p[-1].field, p[1].field);
    if (b >= X && b+X < X*Y) cross = hi(cross, lo(p[-X].field, p[X].field));
    if (cross - p->level > 6*16) p->level = cross;
  }
  for (int b = 0; b < X*Y; ++b) cells[b].field = cells[b].level;
  // Hold measured levels fixed around the occlusion. Alternating sweeps
  // remove the directional bias of a single in-place relaxation.
  for (int k = 0; k < 36; ++k)
    for (int j = 0; j < count; ++j) {
      int b = preview[(k&1) ? j : count-1-j], x = b % X;
      Cell *p = cells+b;
      int a = x > 0 ? p[-1].field : 0;
      int d = x+1 < X ? p[1].field : 0;
      int u = b >= X ? p[-X].field : 0;
      int v = b+X < X*Y ? p[X].field : 0;
      int num = !!a + !!d + !!u + !!v;
      if (num >= 2) {
        int target = (a+d+u+v+num/2)/num;
        p->field = hi(p->level-640, lo(p->level+640, target + (target-p->field)*3/4));
      }
    }
  for (int j = 0; j < count; ++j) {
    int b = preview[j], x = b % X, y = b / X;
    Cell *p = cells+b;
    int delta = p->field - p->level;
    if (absval(delta) < 16) continue;
    delta = (delta + (delta >= 0 ? 8 : -8))/16;
    for (int v = y*S; v < (y+1)*S; v++)
      for (int i = v*W+x*S, end = i+S; i < end; i++) {
        u32 z = clean[i];
        clean[i] = (z & 0xff000000u) | channel((int)(z & 255)+delta) |
                   (channel(green(z)+delta)<<8) | (channel((int)((z>>16)&255)+delta)<<16);
      }
  }
}

// Optional empty-board calibration for a fixed camera. The reference has no
// ink. Store each measured stroke in board coordinates so a camera bump
// cannot leave a second copy behind. Only the current frame and past
// observations enter the reconstruction. The hand estimate is a separate UI layer.

static u8 *gone, *cover;
static int offset_x, offset_y;
__attribute__((export_name("blank_ptr"))) u32 blank_ptr(void) {
  if (F || training_records || learned_update || policy != TEMPORAL || W < 320 || H < 180 || W > 2*H || H > W)
    return 0;
  u32 *base = (u32 *)(candidate + N);
  int pages = ((u32)(base+2*N)+2*N+65535u)>>16;
  int need = pages - (int)__builtin_wasm_memory_size(0);
  if (need > 0 && __builtin_wasm_memory_grow(0,need) == (u32)-1) return 0;
  refboard=base;
  paper=base+N;
  gone=(u8 *)(base+2*N);
  cover=gone+N;
  offset_x=offset_y=0;
  return (u32)base;
}

// The seek archive is in board coordinates. Only prime a freshly
// initialized, calibrated board. No offsets or masks are carried over.
__attribute__((export_name("paper_ptr"))) u32 paper_ptr(int prime) {
  if (!refboard || (prime && F)) return 0;
  if (prime) paper_seeded = 1;
  return (u32)paper;
}

static int registration_error(int dx, int dy) {
  int d=0;
  // Compare the fixed hardware above the board, ignoring the lecturer.
  int hop=hi(1,W/330);
  for (int y=H/55; y<H/8; y+=hop)
    for (int x=W*42/100; x<W*53/100; x+=hop) {
      int i=y*W+x;
      d+=absval(green(refboard[i])-green(img[i+dy*W+dx]));
    }
  return d;
}
static void register_board(void) {
  int best=registration_error(offset_x,offset_y), bx=offset_x, by=offset_y;
  int r=hi(2,W/45), ry=hi(1,H/210);
  for (int y=-ry;y<=ry;++y)
    for(int x=-r;x<=r;++x) {
      int d=registration_error(x,y);
      // Ignore improvement smaller than quantization noise.
      if (d*100 < best*98) {best=d;bx=x;by=y;}
    }
  offset_x=bx; offset_y=by;
}
static int dark_obj(u32 a, int g, int b) {
  int red=a&255,blue=(a>>16)&255;
  return g<hi(67,b-73) || (red-g>27 && red-blue>39) || g<36;
}
static int across(int i, int step) {
  return lo(green(img[i-step]),green(img[i+step]));
}
static int real_surface(int ms) {
  if (!F) {
    for(int i=0;i<N;++i) {if(!paper_seeded)paper[i]=refboard[i]; gone[i]=0;}
    known=X*Y;
  }
  register_board();
  int dx=offset_x, dy=offset_y, off=dx+dy*W;
  int rad=hi(2,(W+150)/305), q=hi(2,rad*3/4);
  int bucket=hi(3,(W+120)/250), cols=(W+bucket-1)/bucket;
  int xa=hi(left,W*88/1280+dx), xb=lo(right,W*1156/1280+dx);
  int ya=hi(top,H*102/720+dy), yb=lo(bottom,H*595/720+dy);
  int total=cols*((H+bucket-1)/bucket);
  for(int k=0;k<total;k++) cover[k]=0;
  for(int k=0;k<X*Y;++k) {
    Cell *c=cells+k;
    c->mean=green(refboard[(k/X)*S*W+(k%X)*S]);
    c->valid=1;c->dirty=1;states[k]=0;
  }
  // Use the most recent person mask to increase sensitivity to a moving
  // sleeve. A stale or oversized mask alone cannot suppress a thin stroke.
  for(int y=ya;y<yb;y+=bucket)
    for(int x=xa;x<xb;x+=bucket) {
      int n=0,m=0,black=0;
      int owner=cells[(y/S)*X+x/S].person;
      for(int v=y;v<lo(y+bucket,yb);v+=2)
        for(int u=x;u<lo(x+bucket,xb);u+=2) {
          int i=v*W+u;
          u32 a=img[i];int g=green(a);
          n+=dark_obj(a,g,green(refboard[i-off])); black+=g<47;
          ++m;
        }
      cover[(y/bucket)*cols+x/bucket]=(n*10>=m*(owner?5:6)) | (black*10>=m*8?4:0);
    }
  // Mark the interior of the foreground and its anti-aliased fringe.
  for(int y=ya;y<yb;y+=bucket)
    for(int x=xa;x<xb;x+=bucket) {
      int k=(y/bucket)*cols+x/bucket;
      int n=0;
      for(int a=-cols;a<=cols;a+=cols)
        for(int b=-1;b<=1;++b)n+=(cover[k+a+b]&1);
      if(n>=2 || (cover[k]&1))cover[k]|=2;
    }
  // Spectacles: the frame is narrow and high contrast, and can look
  // like pen strokes. A broad cluster of very dark tiles indicates
  // hair or a face. Freeze new commits within reach of the eyeglass rim.
  // The grip and the marker lack this large dark core.
  int reach=hi(3,(W*39/1280+bucket-1)/bucket);
  for(int y=ya;y<yb;y+=bucket)
    for(int x=xa;x<xb;x+=bucket) {
      int k=(y/bucket)*cols+x/bucket;
      if (!(cover[k]&4)) continue;
      int dark=0;
      for(int a=-cols;a<=cols;a+=cols)
        for(int b=-1;b<=1;++b)dark+=!!(cover[k+a+b]&4);
      if(dark<8)continue;
      // A dark palm can cover three tiles. Require density across a much
      // wider neighbourhood and enough dark columns to support a head.
      int span=0,mass=0;
      int half=hi(4,(W*34/1280+bucket/2)/bucket);
      int rows=hi(3,half*5/7);
      for(int u=hi(0,x/bucket-half);u<=lo(cols-1,x/bucket+half);u++){
        int votes=0;
        for(int v=hi(0,y/bucket-rows);v<=lo((H-1)/bucket,y/bucket+rows);v++)
          votes+=!!(cover[v*cols+u]&4);
        mass+=votes; span+=(votes>=rows);
      }
      if(span<half+2 || mass*2<(2*half+1)*(2*rows+1))continue;
      int ry=reach*2/3;
      for(int v=hi(0,y/bucket-ry);v<=lo((H-1)/bucket,y/bucket+ry);++v)
        for(int u=hi(0,x/bucket-reach);u<=lo(cols-1,x/bucket+reach);++u)
          cover[v*cols+u]|=8;
    }
  // Local opposed samples cancel smooth shadows. The best cross section
  // keeps faint ink and diagonals, even in the first exposed video frame.
  int events=0;
  for(int y=ya;y<yb;y+=bucket)
    for(int x=xa;x<xb;x+=bucket) {
      int k=(y/bucket)*cols+x/bucket;
      int b=(y/S)*X+x/S;
      if(cover[k]&10) {states[b]|=BLOCKED;continue;}
      for(int v=y;v<lo(y+bucket,yb);v++)
        for(int i=v*W+x, end=v*W+lo(x+bucket,xb);i<end;i++) {
          int j=i-off;
          u32 raw=img[i],blank=refboard[j];
          int g=green(raw), r=raw&255, blue=(raw>>16)&255, white=green(blank);
          int diff=hi(hi(across(i,rad),across(i,rad*W)),
                      hi(across(i,q*(W+1)),across(i,q*(W-1))))-g;
          // A faint or isolated change can be a compression ripple in a
          // moving shadow. Keep its antialiasing when it belongs to a line.
          if (diff>=3 && diff<14) {
            int near=0;
            for (int a=-1; a<=1; ++a) for (int u=-1;u<=1;++u) {
              int id=i+W*a+u;
              int center=green(img[id]);
              near+=(hi(hi(across(id,rad),across(id,rad*W)),
                        hi(across(id,q*(W+1)),across(id,q*(W-1))))-center>=9);
            }
            if (near<2) diff=0;
          }
          int risk=dark_obj(raw,g,white);
          // Test the dark core of nearby objects, independently of the
          // detector's latency. Isolated thin lines do not fill a patch.
          if(diff>2 && ((cover[k-cols-1] | cover[k-cols] | cover[k-cols+1] |
                        cover[k-1] | cover[k+1] | cover[k+cols-1] | cover[k+cols] | cover[k+cols+1]) & 2)) {
            int foreign=0;
            for(int a=-2;a<=2;++a)for(int u=-2;u<=2;++u){
              u32 z=img[i+(W*a+u)*rad]; int c=green(z);
              foreign+=dark_obj(z,c,white);
            }
            if(foreign>=3) continue;
          }
          if (diff>=3 && r-g<25 && g>=32 && g+diff>hi(87,white-51) &&
              (!risk || diff>=22)) {
            // Estimate surrounding paper colour independently of the
            // stroke orientation to retain crossings and feathered edges.
            int hi1=0,hi2=0;
            for(int a=-1;a<=1;++a)for(int u=-1;u<=1;++u){
              int c=green(img[i+(W*a+u)*rad]);
              if(c>=hi1){hi2=hi1;hi1=c;}else if(c>hi2)hi2=c;
            }
            int v0=lo(white-18,hi(diff,hi2-g-1));
            int dr=hi(-26,lo(12,(r-g)-((int)(blank&255)-white)));
            int db=hi(-12,lo(32,(blue-g)-((int)((blank>>16)&255)-white)));
            int red=channel((int)(blank&255)-v0+(dr*lo(v0,26))/26);
            int bl=channel((int)((blank>>16)&255)-v0+(db*lo(v0,26))/26);
            u32 ink=0xff000000u|red|((white-v0)<<8)|(bl<<16);
            if (absval(green(paper[j])-green(ink))>6) {
              states[b]|=WRITTEN; ++events;
            }
            paper[j]=ink; gone[j]=0;
          } else if(paper[j]!=blank && !risk && g>white-40) {
            if(++gone[j]>=2){paper[j]=blank;gone[j]=0;states[b]|=REMOVED;}
          }
        }
    }
  for(int v=0;v<H;v++) {
    int src=hi(0,lo(H-1,v-dy))*W;
    for(int u=0;u<W;u++)clean[v*W+u]=paper[src+hi(0,lo(W-1,u-dx))];
  }
  F++; visited=X*Y; previous_ms=ms;
  if (ms-ask_ms>=560) {ask_ms=ms;return 1;}
  return 0;
}

/* Per-frame sampling estimates local motion and brightness changes. */
__attribute__((export_name("step"))) int step(int ms) {
  if(refboard) return real_surface(ms);
  if (training_records)
    for (int i = 0; i < N; i++) training_records[i * UPDATE_FEATURES] = 0;
  if (!F) {
    previous_ms = ms;
    initial();
    return 0;
  }
  int age = hi(0, ms - mask_ms), blocks = X * Y, big = 0, blur = 0;
  visited = uncertain = 0;
  for (int b = 0; b < blocks; b++) {
    states[b] = 0;
    cells[b].wide = 0;
    cells[b].dirty = 0;
  }
  for (int y = 0, b = 0; y < Y; y++)
    for (int x = 0; x < X; x++, b++) {
      Cell *p = cells + b;
      int n = 0, changed = 0, peak = 0, d = 0, light = 0, motion = 0, solid = 0, bright = 0;
      int xe = lo((x + 1) * S, W), ye = lo((y + 1) * S, H);
      int x0 = lo(x * S + (F & 1), xe - 1), y0 = lo(y * S + ((F >> 1) & 1), ye - 1);
      for (int v = y0; v < ye; v += 2)
        for (int i = v * W + x0, end = v * W + xe; i < end; i += 2) {
          u32 a = img[i], z = mem[i];
          int dist = vdiff(a, z, 0);
          changed += dist > 25;
          peak = hi(peak, dist);
          light += green(z);
          // Measure foreground against the last reference, not the moving frame.
          solid += polarity * (green(anchor[i]) - green(a)) >= 36;
          bright = hi(bright,green(a));
          motion += vdiff(a, old[i], 0) > 20;
          d += lo(32, hi(-32, green(a) - green(anchor[i])));
          n++;
        }
      p->ratio = p->valid ? 100 * changed / n : 0;
      p->shift = p->valid ? d / n : 0;
      p->mean = light / n;
      p->dense = p->valid && solid * 5 >= n * 2;
      p->bright = bright;
      p->dim = p->valid && p->ceiling > bright + 9;
      blur += motion * 8 > n;
      if (motion * 8 > n)
        p->moved = ms;
      p->still = motion * 8 <= n ? lo(255, p->still + 1) : 0;
      p->hide = p->ratio > (policy == RELAXED ? 65 : 43);
      if (!p->valid || peak > 28 || changed > 1 || p->lost_at >= 0)
        grow(x, y, 1);
    }
  int board_vote = 0, lighter = 0, darker = 0, dimmed = 0;
  for (int y = 0, b = 0; y < Y; y++)
    for (int x = 0; x < X; x++, b++) {
      Cell *p = cells + b;
      dimmed += p->dim && !p->adjacent;
      if (p->hide && avg(x, y, 0) >= (policy == RELAXED ? 75 : 55)) {
        grow(x, y, 0);
        big++;
        if (policy >= SYMMETRIC && !p->adjacent) {
          lighter += p->shift > 16;
          darker += p->shift < -16;
        }
      }
      // Use the unchanged board surface to disambiguate dark-on-light versus
      // light-on-dark. A partly committed stroke must not reverse its own polarity.
      if (policy >= SYMMETRIC && p->valid && !p->adjacent && p->ratio < 10 &&
          x * S >= left && x * S < right && y * S >= top && y * S < bottom)
        board_vote += p->mean > 116 ? 1 : -1;
    }
  if (board_vote) polarity = board_vote > 0 ? 1 : -1;
  // A shot change must persist and contain both brightening and darkening.
  // Avoid resetting for a uniform exposure jump or a person crossing the board.
  if (policy >= SYMMETRIC && big * 100 > blocks * 55 && lo(lighter, darker) * 12 > blocks) {
    if (cut_since < 0 || ms < previous_ms) cut_since = ms;
    if (ms - cut_since >= 350 && mask_ms >= cut_since && age <= 600 + lag &&
        blur * 100 < blocks * 2 && people * 5 < blocks) {
      for (int i = 0; i < N; i++) candidate[i] = 0;
      for (int b = 0; b < blocks; b++) {
        Cell *p = cells + b;
        p->held = p->live = p->cool = p->revisit = p->still = 0;
        p->lost_at = -1;
        p->moved = ms;
      }
      known = peak_hold = prev_big = focusN = 0;
      cut_since = -1;
      warning = 1;
      previous_ms = ms;
      resets++;
      initial();
      return 0;
    }
  } else cut_since = -1;
  // Once the person has left, a stable, recently verified unobstructed view can
  // correct both shadows and incomplete thin strokes. Do not copy isolated foreground.
  int departed = last_person >= 0 && mask_ms > last_person && mask_ms - last_person <= 1600 + lag;
  int clear = (!people && age <= 1100 + lag && big * (departed ? 32 : 160) < blocks &&
               blur * 100 < blocks * 2 && F > 2 && ms - calibrated_at >= 320);
  if (clear) {
    calibrated_at = ms;
    calibrations++;
  }
  int ask = 0, local_review = 0;
  for (int y = 0, b = 0; y < Y; y++)
    for (int x = 0; x < X; x++, b++) {
      Cell *p = cells + b;
      /* An old occupied tile must be positively cleared before opening a hole
         in an already observed stroke. A pen-sized change just outside the core can commit. */
      // Rescue residual silhouettes if a later mask confirms a stable empty scene.
      int recheck = clear && departed && p->still >= 3 && mask_ms >= p->moved && age <= 600 + lag;
      if (p->wide) states[b] |= WIDE;
      int local = policy == TEMPORAL && !training_records && !learned_update && p->valid &&
                  x * S >= left && (x + 1) * S <= right && y * S >= top && (y + 1) * S <= bottom;
      // A hand can shade the white surface well beyond its segmentation.
      // Detect coherent falls in the local white level, even when the shadow
      // moves more slowly than the motion threshold. The reference must not
      // darken with each step. A change across the camera is handled separately.
      if (local && p->dim && polarity > 0 && p->ceiling > 115 && dimmed * 3 < blocks) {
        int dark = 0;
        for (int v = hi(0,y-1); v <= lo(Y-1,y+1); ++v)
          for (int u = hi(0,x-1); u <= lo(X-1,x+1); ++u)
            dark += cells[v * X + u].dim;
        if (dark >= 7) {
          p->cool = 1;
          p->held = 1;
          p->lost_at = -1;
          states[b] |= BLOCKED;
          uncertain++;
          for (int v = y*S; v < (y+1)*S; v++)
            for (int i = v*W+x*S, end = i+S; i < end; i++) candidate[i] = 0;
          continue;
        }
      }
      if (local && big * 3 < blocks && cut_since < 0 && resample(x,y,b,ms,age)) {
        visited++;
        continue;
      }
      if (policy >= SYMMETRIC && p->valid &&
          (p->wide || p->held || (local && (p->adjacent || p->dense || mask_ms < p->moved))) &&
          x * S < right && (x + 1) * S > left && y * S < bottom && (y + 1) * S > top) {
        local_review |= review_tile(x, y, ms, big * 3 >= blocks, avg(x, y, 1));
        continue;
      }
      if (recheck) states[b] |= RECHECK;
      int refresh =
          recheck || (clear && age <= 1100 && p->still >= 2 && !p->wide && p->valid && p->ratio < 52);
      int blocked = (p->wide && !recheck) || (p->adjacent && age < 45) ||
                    (p->person && ((p->hide && age < 400) || age < 90 || !p->valid));
      if (!p->valid && (p->adjacent || age > 650 + lag || p->still < 2 || mask_ms < p->moved))
        blocked = 1;
      if (blocked) {
        states[b] |= BLOCKED | (p->valid ? 0 : UNKNOWN);
        p->cool = 1;
        p->revisit = 3;
        p->live = 0;
        continue;
      }
      if (p->cool && !recheck) {
        states[b] |= BLOCKED | (p->valid ? 0 : UNKNOWN);
        p->cool = 0;
        continue;
      }
      p->cool = 0;
      // Revisit changed cells, even after coarse difference subsides. No reference drift.
      if (!refresh && !p->dirty && !p->revisit && p->valid && !(p->live))
        continue;
      if (p->dirty)
        p->revisit = 2;
      else if (p->revisit)
        p->revisit--;
      visited++;
      int xe = lo(W, (x + 1) * S), ye = lo(H, (y + 1) * S);
      int light = avg(x, y, 1), background = avg(x, y, 2);
      int loss = 0, hasInk = 0, observed = p->valid;
      int confirmed = (p->lost_at >= 0 && ms - p->lost_at >= 120 && mask_ms >= p->lost_at &&
                       !p->adjacent && age <= 1500);
      for (int v = y * S; v < ye; v++)
        for (int i = v * W + x * S, end = v * W + xe; i < end; i++) {
          u32 a = img[i], z = mem[i];
          if (!observed) {
            p->ceiling = hi(p->ceiling,green(a));
            anchor[i] = mem[i] = a;
            continue;
          }
          if (vdiff(a, old[i], 0) > 18) {
            hasInk |= z != anchor[i];
            continue;
          }
          int diff = vdiff(a, anchor[i], light);
          u32 next = refresh || diff >= 18 ? a : anchor[i];
          // A possible deletion must return towards the local background color.
          int was = (background > 116 ? 1 : -1) * (background - green(z));
          int now = (background > 116 ? 1 : -1) * (background - green(next));
          if (was > 25 && now <= 17 && now + 20 < was && vdiff(z, next, 0) > 26 && !confirmed) {
            next = z;
            loss++;
          } else if (refresh)
            anchor[i] = a;
          mem[i] = next;
          hasInk |= next != anchor[i];
        }
      if (!observed) {
        p->valid = 1;
        known++;
        p->dirty = 1;
      }
      if (loss > 0) {
        states[b] |= ERASE;
        if (p->lost_at < 0)
          p->lost_at = ms;
        uncertain++;
        if (ms - p->lost_at >= 110 && loss >= 3)
          ask++;
      } else if (p->lost_at >= 0 && p->still)
        p->lost_at = -1;
      p->live = hasInk;
    }
  publish(big * 3 < blocks);
  if (big * 3 < blocks) match_light();
  previous_ms = ms;
  for (int i = 0; i < N; i++)
    old[i] = img[i];
  F++;
  warning = big > blocks * 55 / 100;
  if (big > blocks / 36)
    peak_hold = 1;
  int departure = (!big || big < blocks / 200) && peak_hold;
  if (departure && !people && age < 400)
    peak_hold = 0;
  int sudden = absval(big - prev_big) > blocks / 22;
  prev_big = big;
  // Time is in media milliseconds, independent of input FPS and CPU speed.
  // Coalesce local requests during sustained foreground motion. A newly
  // exposed board still gets the normal departure / sudden-change checks.
  if (ms - ask_ms >= 400 &&
      ((cut_since >= 0 && mask_ms < cut_since) || (local_review && (!people || age >= 600)) ||
       (known < blocks && age >= 480) || (ask >= 6 && age >= 700) || (departure && age >= 420) ||
       (sudden && age > 800) || (age >= 2100) || (ask > 0 && age >= 1200))) {
    ask_ms = ms;
    return 1;
  }
  return 0;
}

// At end of browser playback, consume an exact segmentation of the last
// displayed frame. Never feed the same image into step() twice. Unknown
// cells must already be stable, and the foreground mask must be clear there.
__attribute__((export_name("finish"))) void finish(int ms) {
  if (refboard) return;
  if (!F || ms != mask_ms || warning)
    return;
  for (int y = 0, b = 0; y < Y; y++)
    for (int x = 0; x < X; x++, b++) {
      Cell *p = cells + b;
      if (p->held || p->adjacent || p->still < 3 || (p->valid && (people || prev_big * 32 >= X * Y)))
        continue;
      // A wide foreground can keep a tile locked for several seconds. For this
      // exact final snapshot use the last observed motion, not the later unlock time.
      if (ms - p->moved < 120)
        continue;
      if (!p->valid)
        known++;
      if (p->lost_at >= 0 && uncertain > 0)
        uncertain--;
      p->valid = 1;
      p->lost_at = -1;
      states[b] = RECHECK;
      int xe = lo(W, (x + 1) * S), ye = lo(H, (y + 1) * S);
      for (int v = y * S; v < ye; v++)
        for (int i = v * W + x * S, end = v * W + xe; i < end; i++)
          clean[i] = anchor[i] = mem[i] = img[i];
    }
}

/* Optional preview renderer. Keep all drawing separate from the estimator.
   Foreground softening uses a low-pass image reconstructed from cell means.
   Only apply it to large changes, so stationary pen strokes stay in focus.
   Endpoints are bit-identical to the captured / reconstructed RGBA frames. */
__attribute__((export_name("preview_ptr"))) u32 preview_ptr(void) { return (u32)preview; }
static u32 blend(u32 a, u32 b, int t) {
  const u32 m = 0xff00ffu, k = 0xff00u;
  return 0xff000000u | ((((a & m) * (256 - t) + (b & m) * t) >> 8) & m) |
         ((((a & k) * (256 - t) + (b & k) * t) >> 8) & k);
}
static int clamp(int v) { return hi(0, lo(256, v)); }
__attribute__((export_name("compose"))) void compose(int percent, int soften) {
  if (percent <= 0 || percent >= 100) {
    u32 *src = percent >= 100 ? img : clean;
    for (int i = 0; i < N; i++)
      preview[i] = src[i];
    return;
  }
  int alpha = (percent * 256 + 50) / 100;
  if (soften) {
    for (int y = 0, b = 0; y < Y; y++)
      for (int x = 0; x < X; x++, b++) {
        int x0 = x * S, x1 = lo(x0 + S, W), y0 = y * S, y1 = lo(y0 + S, H);
        int count = 0, r = 0, g = 0, bl = 0;
        for (int j = y0; j < y1; j += 2)
          for (int i = j * W + x0, end = j * W + x1; i < end; i += 2) {
            u32 a = img[i];
            r += a & 255;
            g += green(a);
            bl += (a >> 16) & 255;
            count++;
          }
        tiny[b] = 0xff000000u | (r / count) | ((g / count) << 8) | ((bl / count) << 16);
      }
  }
  for (int y = 0, b = 0; y < Y; y++)
    for (int x = 0; x < X; x++, b++) {
      int x0 = x * S, x1 = lo(x0 + S, W), y0 = y * S, y1 = lo(y0 + S, H);
      if (F > 1 && !cells[b].dirty && cells[b].valid && percent < 80) {
        for (int j = y0; j < y1; j++)
          for (int i = j * W + x0, end = j * W + x1; i < end; i++)
            preview[i] = clean[i];
        continue;
      }
      int base = F > 1 ? avg(x, y, 2) : 0;
      for (int j = y0; j < y1; j++) {
        int v = (j - y0) * 256 / S - 128, row = hi(0, lo(Y - 1, y + (v < 0 ? -1 : 1))), fy = absval(v);
        for (int u = x0, i = j * W + x0; u < x1; u++, i++) {
          u32 z = clean[i], a = img[i];
          int m = clamp((vdiff(a, z, 0) - 9) * 8);
          if (!m || F <= 1) {
            preview[i] = blend(z, a, alpha);
            continue;
          }
          int s = clamp(((base > 110 ? 1 : -1) * (base - green(z)) - 8) * 6);
          int k = alpha - ((s * lo(alpha, 256 - alpha) * m) >> 16);
          if (soften) {
            int f = (u - x0) * 256 / S - 128, col = hi(0, lo(X - 1, x + (f < 0 ? -1 : 1))),
                fx = absval(f);
            u32 top = blend(tiny[b], tiny[y * X + col], fx);
            u32 bot = blend(tiny[row * X + x], tiny[row * X + col], fx);
            a = blend(a, blend(top, bot, fy), m * lo(256, 2 * (256 - alpha)) >> 8);
          }
          preview[i] = blend(z, a, k);
        }
      }
    }
}
