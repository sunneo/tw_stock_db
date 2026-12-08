// 與 numpy.random.RandomState 位元相同的亂數：MT19937（init_genrand 播種）、random_sample（53 位元 double）、
// uniform、randint（遮罩拒絕抽樣）。Python 版的 nbody3d.py／fluid3d.py 用的就是這一套，照同樣的呼叫順序抽，初始狀態才會一樣。
#ifndef FA_NP_RANDOM_H
#define FA_NP_RANDOM_H
#include <cstdint>

class NpRandom {
public:
    // RandomState(seed)：整數種子走 init_genrand（seed 取低 32 位元）
    explicit NpRandom(uint32_t seed = 1) { init(seed); }

    void init(uint32_t seed) {
        mt_[0] = seed;
        for (int i = 1; i < 624; i++)
            mt_[i] = 1812433253u * (mt_[i - 1] ^ (mt_[i - 1] >> 30)) + (uint32_t)i;
        pos_ = 624;
    }

    // genrand_int32
    uint32_t next32() {
        if (pos_ >= 624) twist();
        uint32_t y = mt_[pos_++];
        y ^= (y >> 11);
        y ^= (y << 7) & 0x9d2c5680u;
        y ^= (y << 15) & 0xefc60000u;
        y ^= (y >> 18);
        return y;
    }

    // random_sample()：[0, 1)，53 位元，兩個 32 位元數組成（與 numpy 的 legacy 版相同）
    double randomSample() {
        uint32_t a = next32() >> 5, b = next32() >> 6;
        return (a * 67108864.0 + b) / 9007199254740992.0;
    }

    // uniform(low, high) = low + (high - low) * random_sample()
    double uniform(double low, double high) { return low + (high - low) * randomSample(); }

    // randint(low, high)：high 不包含在內；遮罩拒絕抽樣（legacy RandomState 的做法）
    int64_t randint(int64_t low, int64_t high) {
        uint64_t rng = (uint64_t)(high - low - 1);
        uint64_t mask = rng;
        mask |= mask >> 1; mask |= mask >> 2; mask |= mask >> 4; mask |= mask >> 8; mask |= mask >> 16; mask |= mask >> 32;
        uint64_t val;
        do {
            val = (uint64_t)next32() & mask;
        } while (val > rng);
        return low + (int64_t)val;
    }

private:
    uint32_t mt_[624];
    int pos_ = 624;

    void twist() {
        for (int i = 0; i < 624; i++) {
            uint32_t y = (mt_[i] & 0x80000000u) | (mt_[(i + 1) % 624] & 0x7fffffffu);
            mt_[i] = mt_[(i + 397) % 624] ^ (y >> 1) ^ ((y & 1u) ? 0x9908b0dfu : 0u);
        }
        pos_ = 0;
    }
};

#endif
