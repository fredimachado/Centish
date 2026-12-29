// SPDX-License-Identifier: AGPL-3.0-only
// Low-latency live player for the adjacent Soundor Centish.vst3: ASIO on Windows,
// CoreAudio on macOS, ALSA on Linux.
#include <juce_audio_processors/juce_audio_processors.h>
#include <juce_audio_devices/juce_audio_devices.h>
#include <atomic>
#include <cmath>
#include <cstdlib>

using namespace juce;

class Player;
static String checkRecall (Player&);
static String checkCabinets();

// Files that travel with the app sit beside it: next to the exe, or on macOS
// next to the .app bundle rather than inside it.
static File sibling (const String& name)
{
    return File::getSpecialLocation (File::currentApplicationFile).getSiblingFile (name);
}

// The amp: beside the app, or on macOS inside it, where the release puts it so the
// .app can be moved anywhere.
static File pluginFile()
{
   #if JUCE_MAC
    const auto inside = File::getSpecialLocation (File::currentApplicationFile)
                            .getChildFile ("Contents/PlugIns/Centish.vst3");
    if (inside.exists())
        return inside;
   #endif
    return sibling ("Centish.vst3");
}

static std::unique_ptr<AudioIODeviceType> createBackend()
{
   #if JUCE_WINDOWS
    return std::unique_ptr<AudioIODeviceType> (AudioIODeviceType::createAudioIODeviceType_ASIO());
   #elif JUCE_MAC
    return std::unique_ptr<AudioIODeviceType> (AudioIODeviceType::createAudioIODeviceType_CoreAudio());
   #else
    return std::unique_ptr<AudioIODeviceType> (AudioIODeviceType::createAudioIODeviceType_ALSA());
   #endif
}

static File settingsFile()
{
    return File::getSpecialLocation (File::userApplicationDataDirectory)
        .getChildFile ("Centish").getChildFile ("Live.xml");
}

static int chooseBuffer (int requested, const Array<int>& available, int preferred)
{
    return requested > 0 && available.contains (requested) ? requested : preferred;
}

// The window sizes on offer, as percentages. A screen with many pixels shows the
// window small at 100%, and nothing tells us when the desktop does not scale it.
// The amp's editor is sized to them (it is resizable, within these limits and its
// own aspect ratio), and the controls below it are drawn at the same zoom.
static const int windowScales[] { 75, 100, 125, 150, 175, 200, 250, 300 };

// Dragging the editor's own resize handle gives the sizes between them.
static int chooseScale (int requested)
{
    return requested > 0 ? jlimit (75, 300, requested) : 100;
}

// The audio device to open: the saved one if it is installed, else the only one
// there is. With several and none chosen yet it is empty: the player picks.
static String chooseDriver (const StringArray& installed, const String& saved)
{
    if (saved.isNotEmpty() && installed.contains (saved))
        return saved;
    return installed.size() == 1 ? installed[0] : String();
}

class Player final : private AudioIODeviceCallback
{
public:
    ~Player() override { disconnect(); }

    String load()
    {
        OwnedArray<PluginDescription> list;
        format.findAllTypesForFile (list, pluginFile().getFullPathName());
        if (list.isEmpty())
            return "Keep the Centish.vst3 folder next to Centish Live.";

        String error;
        amp = format.createInstanceFromDescription (*list[0], 44100.0, 128, error);
        if (! amp)
            return "Could not open the Centish plug-in. " + error;

        auto buses = amp->getBusesLayout();
        buses.getChannelSet (true, 0) = AudioChannelSet::mono();
        buses.getChannelSet (false, 0) = AudioChannelSet::stereo();
        if (! amp->setBusesLayout (buses))
            return "Centish requires a mono input and two outputs.";
        return {};
    }

    // The host owns routing. Let Soundor serialize the whole amp just as in a DAW.
    // Both calls run on the message thread, with the audio stream stopped.
    void restore (const File& file)
    {
        auto xml = parseXML (file);
        if (! xml || ! xml->hasTagName ("CentishLive") || xml->getIntAttribute ("version") != 1)
            return;

        input = xml->getIntAttribute ("input") == 1 ? 0 : 1;
        muted = xml->getBoolAttribute ("muted", false);
        bufferSize = jmax (0, xml->getIntAttribute ("buffer"));
        scale = chooseScale (xml->getIntAttribute ("scale", 100));
        driver = xml->getStringAttribute ("driver");
        MemoryBlock state;
        if (state.fromBase64Encoding (xml->getStringAttribute ("amp")) && ! state.isEmpty())
            amp->setStateInformation (state.getData(), (int) state.getSize());
    }

    bool save (const File& file)
    {
        MemoryBlock state;
        amp->getStateInformation (state);
        if (state.isEmpty())
            return false;

        XmlElement xml ("CentishLive");
        xml.setAttribute ("version", 1);
        xml.setAttribute ("input", input.load() + 1);
        xml.setAttribute ("muted", (int) muted.load());
        xml.setAttribute ("buffer", bufferSize);
        xml.setAttribute ("scale", scale);
        xml.setAttribute ("driver", driver);
        xml.setAttribute ("amp", state.toBase64Encoding());
        // writeTo uses a temporary file, preserving the last save if writing fails.
        return file.getParentDirectory().createDirectory().wasOk() && xml.writeTo (file);
    }

    String connect (int requestedSize)
    {
        disconnect();
        lastCallbacks = callbacks.load();
        if (! backend)
            return "Audio is unavailable.";
        const auto installed = drivers();
        if (installed.isEmpty())
           #if JUCE_WINDOWS
            return "No ASIO driver found. Install your audio interface's ASIO driver and connect it.";
           #else
            return "No audio interface found. Connect one and press Retry.";
           #endif
        const auto chosen = chooseDriver (installed, driver);
        if (chosen.isEmpty())
            return driver.isEmpty() ? "Choose your audio interface in the Driver list."
                                    : driver + " is not installed or connected. Choose another driver.";
        // Remembered only once it is chosen: a missing saved driver is kept for the next connection.
        driver = chosen;

        device.reset (backend->createDevice (driver, driver));
        if (! device)
            return driver + " is unavailable. Check the connection and close other audio hosts.";
        const auto inputs = device->getInputChannelNames().size();
        if (inputs < 1 || device->getOutputChannelNames().size() < 2)
            return driver + " needs an input and two outputs. Choose another interface.";

        const auto rate = device->getCurrentSampleRate();
        const auto size = chooseBuffer (requestedSize, device->getAvailableBufferSizes(),
                                        device->getDefaultBufferSize());
        // The masks enable inputs 1 and 2 (just 1 on a single-input device) and
        // outputs 1 and 2. The amp gets just the selected input.
        auto error = device->open (BigInteger (inputs >= 2 ? 3 : 1), BigInteger (3), rate, size);
        if (error.isNotEmpty())
            return error;
        device->start (this);
        if (! device->isPlaying())
            return "Audio did not start. Close any other app using " + driver + " and retry.";
        bufferSize = device->getCurrentBufferSizeSamples();
        return {};
    }

    // The audio interfaces, scanned afresh so a newly connected one appears. Only
    // those that can both record and play (every ASIO driver is in both lists).
    StringArray drivers()
    {
        if (! backend)
            return {};
        backend->scanForDevices();
        const auto outputs = backend->getDeviceNames (false);
        const auto inputs = backend->getDeviceNames (true);
        StringArray both;
        for (const auto& name : outputs)
            if (inputs.contains (name))
                both.add (name);
        return both;
    }

    void disconnect()
    {
        if (device)
        {
            if (device->isPlaying())
                bufferSize = device->getCurrentBufferSizeSamples();
            device->stop();
            device->close();
            device.reset();
        }
    }

    String status() const
    {
        if (! device || ! device->isPlaying())
            return "Audio stopped";
        const auto sr = device->getCurrentSampleRate();
        const auto latency = device->getInputLatencyInSamples() + device->getOutputLatencyInSamples();
        auto info = String (sr / 1000, 1) + " kHz   /   Out 1-2";
        if (sr > 0 && latency > 0)
            info += "   /   " + String (1000.0 * latency / sr, 1) + " ms reported I/O";
        return info;
    }

    // What the audio thread did since the last call, for the panel: whether
    // blocks still arrive, and the loudest input and output in them.
    String activity()
    {
        if (badLayout.load())
            return "Live cannot use this interface: it offers " + String (seenIn.load()) + " inputs and "
                   + String (seenOut.load()) + " outputs.";
        const auto count = callbacks.load();
        const auto stalled = count == lastCallbacks;
        lastCallbacks = count;
        if (stalled)
            return "No audio is arriving from " + driver + ". Try another buffer size or reconnect it.";
        auto db = [] (float gain)
        {
            return gain > 0.00003f ? String (roundToInt (Decibels::gainToDecibels (gain))) + " dB" : String ("silent");
        };
        return "In " + db (inPeak.exchange (0)) + "   Out " + db (outPeak.exchange (0));
    }

    // Exercise the actual VST3 in memory. No ASIO device, recording or playback.
    String check()
    {
        String result;
        for (auto rate : { 44100, 48000 })
        {
            for (auto n : { 64, 128, 256 })
            {
                prepare (rate, n);
                AudioBuffer<float> source (2, n), dest (2, n);
                source.clear();
                // Leave input 1 silent to catch accidental channel selection.
                source.setSample (1, 0, 0.25f);
                int first = -1;
                float peak = 0;
                for (int b = 0; b < 24; ++b)
                {
                    process (source.getArrayOfReadPointers(), 2, dest.getArrayOfWritePointers(), n);
                    for (int i = 0; i < n; ++i)
                    {
                        const auto x = dest.getSample (0, i);
                        if (! std::isfinite (x) || x != dest.getSample (1, i))
                            return "FAIL: non-finite signal or unmatched mono outputs";
                        peak = jmax (peak, std::abs (x));
                        if (first < 0 && std::abs (x) > 1.0e-6f)
                            first = b * n + i;
                    }
                    source.clear();
                }
                amp->releaseResources();
                if (first < 0 || first >= n || peak < 0.0001f)
                    return "FAIL: no processed signal in the first block";
                result += String (rate) + " Hz, " + String (n) + " samples, first output at sample "
                          + String (first) + ", peak " + String (peak, 5) + "\n";
            }
        }
        for (const auto& checked : { checkRecall (*this), checkCabinets() })
        {
            if (checked.startsWith ("FAIL"))
                return checked;
            result += checked;
        }
        return result;
    }

    std::atomic<int> input { 1 }; // zero-based
    std::atomic<bool> muted { false };
    std::atomic<uint64_t> callbacks { 0 };
    std::atomic<float> inPeak { 0 }, outPeak { 0 };
    std::atomic<bool> badLayout { false };
    std::atomic<int> seenIn { 0 }, seenOut { 0 };
    int scale = 100;    // The window size, in percent.
    int bufferSize = 0; // Last working buffer size. Zero selects the driver's preference.
    String driver;      // The audio interface in use or last used. Empty: not chosen yet.
    VST3PluginFormat format;
    std::unique_ptr<AudioPluginInstance> amp;
    std::unique_ptr<AudioIODeviceType> backend { createBackend() };
    std::unique_ptr<AudioIODevice> device;

private:
    MidiBuffer midi;
    float level = 0;
    uint64_t lastCallbacks = 0;

    void prepare (double rate, int n)
    {
        level = 0;
        amp->setRateAndBufferSizeDetails (rate, n);
        amp->prepareToPlay (rate, n);
    }

    void audioDeviceAboutToStart (AudioIODevice* d) override
    {
        prepare (d->getCurrentSampleRate(), d->getCurrentBufferSizeSamples());
    }

    void audioDeviceStopped() override { amp->releaseResources(); }

    void process (const float* const* in, int numIn, float* const* out, int n)
    {
        ScopedNoDenormals noDenormals;
        AudioBuffer<float> block (out, 2, n);
        // A single-input interface has only input 1, whichever one is chosen.
        block.copyFrom (0, 0, in[jmin (input.load(), numIn - 1)], n);
        inPeak.store (jmax (inPeak.load(), block.getMagnitude (0, 0, n)));
        block.clear (1, 0, n);
        midi.clear();
        amp->processBlock (block, midi);

        // Match the original standalone's monitoring level. No dry mix or queue.
        const float target = muted.load() ? 0.0f : 0.55f;
        block.applyGainRamp (0, n, level, target);
        level = target;
        outPeak.store (jmax (outPeak.load(), block.getMagnitude (0, 0, n)));
    }

    void audioDeviceIOCallbackWithContext (const float* const* in, int ni,
                                           float* const* out, int no, int n,
                                           const AudioIODeviceCallbackContext&) override
    {
        ++callbacks;
        // Some interfaces (ALSA's fixed-channel USB ones) hand over every channel they
        // have. The amp uses the first two inputs and outputs and silences the rest.
        const auto usable = ni >= 1 && no >= 2 && in[0] && (ni < 2 || in[1]) && out[0] && out[1];
        badLayout = ! usable;
        seenIn = ni;
        seenOut = no;
        if (usable)
            process (in, jmin (ni, 2), out, n);
        for (int i = usable ? 2 : 0; i < no; ++i)
            if (out[i])
                FloatVectorOperations::clear (out[i], n);
    }
};

// Only used by --check. Use fresh plug-in instances and a disposable settings file.
static String checkRecall (Player& first)
{
    const TemporaryFile temp (String (".xml"));
    const auto& file = temp.getFile();
    if (chooseBuffer (256, { 64, 128, 256 }, 128) != 256
        || chooseBuffer (256, { 64, 128 }, 128) != 128
        || chooseBuffer (0, { 64, 128 }, 128) != 128)
        return "FAIL: audio buffer selection";
    if (chooseScale (0) != 100 || chooseScale (100) != 100 || chooseScale (140) != 140 || chooseScale (20) != 75
        || chooseScale (1000) != 300 || chooseScale (-5) != 100)
        return "FAIL: window size selection";
    if (chooseDriver ({ "A", "B" }, "B") != "B" || chooseDriver ({ "A" }, String()) != "A"
        || chooseDriver ({ "A" }, "Z") != "A" || chooseDriver ({ "A", "B" }, String()).isNotEmpty()
        || chooseDriver ({ "A", "B" }, "Z").isNotEmpty() || chooseDriver ({}, "A").isNotEmpty())
        return "FAIL: audio interface selection";

    auto find = [] (Player& p, const String& name) -> AudioProcessorParameter*
    {
        for (auto* parameter : p.amp->getParameters())
            if (parameter->getName (64) == name)
                return parameter;
        return nullptr;
    };
    // Values are normalized positions from the host's point of view.
    const struct { const char* name; float value; } settings[] {
        { "Input", 0.625f }, { "Volume", 0.65f }, { "Treble", 0.71f }, { "Bass", 0.42f },
        { "Middle", 0.23f }, { "Lead Drive", 0.59f }, { "Lead Master", 0.31f },
        { "Master", 0.47f }, { "Lead", 0.0f }, { "Rhythm Bright", 1.0f },
        { "Lead Bright", 1.0f }, { "Lead Fat", 1.0f }, { "EQ", 1.0f },
        { "EQ 80", 0.8f }, { "EQ 240", 0.55f }, { "EQ 750", 0.2f }, { "EQ 2200", 0.6f },
        { "EQ 6600", 0.9f }, { "Output", 0.5f }, { "Double", 1.0f }, { "Spread", 0.5f },
        { "Bypass", 1.0f }, { "Cab", 0.0f }, { "Oversampling", 1.0f }, { "Gate", 0.5f },
        { "Input Boost", 1.0f }, { "Boost Type", 0.5f }, { "Boost Level", 0.75f },
        { "Input EQ", 1.0f }, { "EQ Type", 0.5f }, { "EQ Frequency", 0.5f },
        { "EQ Q", 0.75f }, { "EQ Gain", 0.75f }, { "Low Cut", 0.5f },
        { "High Cut", 0.5f }, { "Definition", 0.25f },
        { "Input Boost R", 1.0f }, { "Boost Type R", 1.0f },
        { "Boost Level R", 0.25f }, { "Input EQ R", 1.0f },
        { "EQ Type R", 1.0f }, { "EQ Frequency R", 0.75f },
        { "EQ Q R", 0.25f }, { "EQ Gain R", 0.25f },
        { "Low Cut R", 0.25f }, { "High Cut R", 0.75f },
        { "Definition R", 0.75f }
    };
    if (! file.replaceWithText ("<incomplete"))
        return "FAIL: cannot create test settings";
    first.restore (file);
    if (first.input != 1 || first.bufferSize != 0 || first.muted || first.driver.isNotEmpty()
        || first.scale != 100)
        return "FAIL: corrupt settings changed startup defaults";
    first.input = 0;
    first.scale = 200;
    first.bufferSize = 256;
    first.muted = true;
    first.driver = "Test Audio Interface";
    for (const auto& [name, value] : settings)
    {
        auto* parameter = find (first, name);
        if (! parameter)
            return String ("FAIL: missing parameter ") + name;
        parameter->setValueNotifyingHost (value);
    }
    AudioBuffer<float> block (2, 128);
    MidiBuffer midi;
    block.clear();
    first.amp->prepareToPlay (44100, 128);
    first.amp->processBlock (block, midi);
    first.amp->releaseResources();
    if (! first.save (file))
        return "FAIL: could not save the temporary session";

    Player second;
    if (const auto error = second.load(); error.isNotEmpty())
        return "FAIL: " + error;
    second.restore (file);
    if (second.input != first.input.load() || second.bufferSize != first.bufferSize
        || second.muted != first.muted.load() || second.driver != first.driver
        || second.scale != first.scale)
        return "FAIL: routing, driver or mute changed on restore";
    for (const auto& [name, value] : settings)
    {
        auto* parameter = find (second, name);
        if (! parameter || std::abs (parameter->getValue() - value) > 0.0001f)
            return String ("FAIL: ") + name + " did not restore, got "
                   + String (parameter ? parameter->getValue() : -1.0f);
    }
    return "All amp parameters, input, mute, buffer, driver and fallback checks passed.\n";
}

// The amp's own document, which JUCE wraps in its own. `change` edits it in place.
static var ampDocument (AudioPluginInstance& amp, const std::function<void (var&)>& change = {})
{
    MemoryBlock data, json;
    amp.getStateInformation (data);
    auto xml = AudioProcessor::getXmlFromBinary (data.getData(), (int) data.getSize());
    auto* component = xml ? xml->getChildByName ("IComponent") : nullptr;
    if (! component || ! json.fromBase64Encoding (component->getAllSubText()))
        return {};
    auto document = JSON::parse (json.toString());
    if (change && document["state"].isObject() && document["parameters"].isObject())
    {
        change (document);
        const auto text = JSON::toString (document, true);
        component->deleteAllTextElements();
        component->addTextElement (MemoryBlock (text.toRawUTF8(), text.getNumBytesAsUTF8()).toBase64Encoding());
        AudioProcessor::copyXmlToBinary (*xml, data);
        amp.setStateInformation (data.getData(), (int) data.getSize());
    }
    return document;
}

// Impulse responses recalled from the settings alone: these are made here, and no
// WAV of them exists. Part of --check, on the same terms as checkRecall.
static String checkCabinets()
{
    // A decaying noise as lib/src/ir.rs packs it: format, rate, id, name, samples.
    auto response = [] (uint32 seed, float gain)
    {
        constexpr uint32 rate = 48000;
        constexpr int length = 4800;
        Array<var> samples;
        uint32 id = 0x811c9dc5;
        auto hash = [&id] (uint32 word)
        {
            for (int shift = 0; shift < 32; shift += 8)
                id = (id ^ ((word >> shift) & 255)) * 0x01000193;
        };
        hash (rate);
        for (int i = 0; i < length; ++i)
        {
            seed = seed * 1664525 + 1013904223;
            const auto noise = (float) (seed / 2147483648.0 - 1.0);
            const auto sample = gain * 0.1f * noise * std::exp (-7.0f * (float) i / (float) length);
            uint32 bits;
            std::memcpy (&bits, &sample, sizeof bits);
            hash (bits);
            samples.add ((int64) bits);
        }
        Array<var> words;
        for (const uint32 word : { (uint32) 1, rate, jmax (id, (uint32) 1), (uint32) 4,
                                   (uint32) ByteOrder::littleEndianInt ("Test") })
            words.add ((int64) word);
        words.addArray (samples);
        return var (words);
    };
    struct Session { var left, right; int leftTrim, rightTrim; bool stereo, dual, cab; };
    auto set = [] (Player& p, const Session& s)
    {
        ampDocument (*p.amp, [&s] (var& document)
        {
            auto* state = document["state"].getDynamicObject();
            state->setProperty ("irLeft", s.left);
            state->setProperty ("irRight", s.right);
            state->setProperty ("irLeftTrim", s.leftTrim);
            state->setProperty ("irRightTrim", s.rightTrim);
            state->setProperty ("irLinked", false);
            state->setProperty ("irStereo", s.stereo);
            auto* parameters = document["parameters"].getDynamicObject();
            parameters->setProperty ("double", s.dual);
            parameters->setProperty ("cab", s.cab);
        });
    };
    constexpr int blockSize = 128, frames = 128 * blockSize;
    auto render = [] (Player& p)
    {
        AudioBuffer<float> out (2, frames), block (2, blockSize);
        MidiBuffer midi;
        p.amp->prepareToPlay (48000, blockSize);
        for (int at = 0; at < frames; at += blockSize)
        {
            block.clear();
            for (int i = 0; i < blockSize; ++i)
                block.setSample (0, i, 0.2f * std::sin (0.02f * (float) (at + i)));
            p.amp->processBlock (block, midi);
            for (int side = 0; side < 2; ++side)
                out.copyFrom (side, at, block, side, 0, blockSize);
        }
        p.amp->releaseResources();
        return out;
    };
    // How far one output is from another, as a part of the latter.
    auto apart = [] (const AudioBuffer<float>& a, int side, const AudioBuffer<float>& b, int other)
    {
        AudioBuffer<float> difference (1, frames);
        difference.copyFrom (0, 0, a, side, 0, frames);
        difference.addFrom (0, 0, b, other, 0, frames, -1.0f);
        const auto level = b.getRMSLevel (other, 0, frames);
        return level > 0.001f ? difference.getRMSLevel (0, 0, frames) / level : 1000.0f;
    };
    auto same = [&apart] (const AudioBuffer<float>& a, const AudioBuffer<float>& b, float limit)
    {
        return apart (a, 0, b, 0) <= limit && apart (a, 1, b, 1) <= limit;
    };

    Player player;
    if (const auto error = player.load(); error.isNotEmpty())
        return "FAIL: " + error;
    auto play = [&] (const Session& s) { set (player, s); return render (player); };
    const auto left = response (1, 1.0f), right = response (2, 1.0f);
    const var none { Array<var>() };
    // Both at the left's trim, 6 dB down. The right's is not in use.
    const Session pair { left, right, -60, 90, true, true, true };
    auto session = pair;
    const auto heard = play (pair);
    if (apart (heard, 0, heard, 1) < 0.1f)
        return "FAIL: the two sides of a stereo response sound alike";
    const auto quieter = std::pow (10.0f, -6.0f / 20.0f);
    if (! same (play ({ response (1, quieter), response (2, quieter), 0, 0, false, true, true }), heard, 0.001f))
        return "FAIL: a stereo response does not play at its trim";
    if (! same (play ({ left, right, -60, -60, false, true, true }), heard, 0.0f)
        || same (play ({ left, right, -60, 90, false, true, true }), heard, 0.01f))
        return "FAIL: separate sides do not play at trims of their own";

    session.cab = false;
    if (! same (play (session), play ({ none, none, 0, 0, false, true, false }), 0.0f))
        return "FAIL: a response is heard with Cab off";

    // One voice, on both outputs, and nothing of the right response.
    session = pair;
    session.dual = false;
    const auto single = play (session);
    if (apart (single, 0, single, 1) > 0.0f
        || ! same (play ({ left, none, -60, 0, false, false, true }), single, 0.0f))
        return "FAIL: the right response is heard with Double off";

    // It is kept all the same, and heard when Double is on again.
    set (player, session);
    const TemporaryFile temp (String (".xml"));
    if (! player.save (temp.getFile()))
        return "FAIL: could not save the temporary cabinets";
    Player recalled;
    if (const auto error = recalled.load(); error.isNotEmpty())
        return "FAIL: " + error;
    recalled.restore (temp.getFile());
    if (JSON::toString (ampDocument (*recalled.amp)) != JSON::toString (ampDocument (*player.amp)))
        return "FAIL: the cabinets changed on restore";
    if (! same (render (recalled), single, 0.0f))
        return "FAIL: the restored cabinets sound different";
    set (recalled, pair);
    if (! same (render (recalled), heard, 0.0f))
        return "FAIL: the right response did not return with Double";
    return "Stereo responses, their trims, Cab and Double play and restore without a file.\n";
}

class Panel final : public Component, private Timer
{
public:
    explicit Panel (Player& p) : player (p), editor (p.amp->createEditorAndMakeActive())
    {
        if (editor)
        {
            addAndMakeVisible (*editor);
            editorSize = { editor->getWidth(), editor->getHeight() };
        }
        setOpaque (true);
        addAndMakeVisible (controls);
        for (auto* c : { static_cast<Component*> (&info), static_cast<Component*> (&input),
                         static_cast<Component*> (&buffer), static_cast<Component*> (&action),
                         static_cast<Component*> (&driverLabel), static_cast<Component*> (&driver),
                         static_cast<Component*> (&levels), static_cast<Component*> (&scale) })
            controls.addAndMakeVisible (*c);
        driverLabel.setText ("Audio interface", dontSendNotification);
        driverLabel.setColour (Label::textColourId, Colour (0xffbdc4bb));
        driverLabel.setFont (FontOptions (14.0f));
        driver.setTextWhenNothingSelected ("Choose an audio interface");
        // A new driver starts at its own preferred buffer: sizes differ between drivers.
        driver.onChange = [this] { player.driver = driver.getText(); open (0); };
        info.setColour (Label::textColourId, Colour (0xffebefe5));
        info.setFont (FontOptions (14.0f));
        levels.setColour (Label::textColourId, Colour (0xffbdc4bb));
        levels.setFont (FontOptions (14.0f));
        // Only the sizes that fit the screen, so the window cannot open off its edge.
        const auto fits = largestFit();
        player.scale = jmin (player.scale, fits);
        for (int pct : windowScales)
            scale.addItem ("Size " + String (pct) + "%", pct);
        for (int pct : windowScales)
            scale.setItemEnabled (pct, pct <= fits);
        scale.onChange = [this]
        {
            player.scale = scale.getSelectedId();
            fitScale();
            recentre();
        };
        input.addItem ("Input 1", 1);
        input.addItem ("Input 2", 2);
        input.setSelectedId (player.input.load() + 1, dontSendNotification);
        input.onChange = [this] { player.input = input.getSelectedId() - 1; };
        buffer.onChange = [this] { open (buffer.getSelectedId()); };
        action.onClick = [this]
        {
            if (failed)
                open (player.bufferSize);
            else
            {
                player.muted = ! player.muted;
                action.setButtonText (player.muted ? "Unmute" : "Mute");
            }
        };
        action.setColour (TextButton::buttonColourId, Colour (0xff47544c));
        controls.setBounds (0, editorSize.y, panelWidth(), stripHeight);
        fitScale();
    }

    ~Panel() override
    {
        stopTimer();
        player.disconnect();
    }

    void open (int requestedSize)
    {
        stopTimer();
        auto error = player.connect (requestedSize);
        failed = error.isNotEmpty();
        showDrivers();
        buffer.clear (dontSendNotification);
        if (failed)
        {
            player.disconnect();
            levels.setText ({}, dontSendNotification);
            info.setText (error, dontSendNotification);
            action.setButtonText ("Retry");
        }
        else
        {
            auto actual = player.device->getCurrentBufferSizeSamples();
            auto sizes = player.device->getAvailableBufferSizes();
            sizes.addIfNotAlreadyThere (actual);
            sizes.sort();
            for (int n : sizes)
                if (n == actual || (n >= 32 && n <= 1024))
                    buffer.addItem (String (n) + " samples", n);
            buffer.setSelectedId (actual, dontSendNotification);
            action.setButtonText (player.muted ? "Unmute" : "Mute");
            info.setText (player.status(), dontSendNotification);
            levels.setText ({}, dontSendNotification);
            startTimerHz (2);
        }
        buffer.setEnabled (! failed);
    }

    void paint (Graphics& g) override { g.fillAll (Colour (0xff202822)); }

    // The hosted editor takes the plug-in's own size when it first shows, so the
    // chosen size is applied again once the window is up.
    void refit()
    {
        fitScale();
        following = true;
    }

    // Dragging the editor's own resize handle resizes just the editor. The window
    // and the controls go with it.
    void childBoundsChanged (Component* child) override
    {
        if (! following || child != editor.get())
            return;
        zoom = (float) editor->getWidth() / (float) editorSize.x;
        player.scale = roundToInt (zoom * 100.0f);
        fitWindow (editor->getHeight());
    }

    // The window follows the panel's new size a moment later, so it is centred then.
    void recentre()
    {
        MessageManager::callAsync ([top = Component::SafePointer<Component> (getTopLevelComponent())]
        {
            if (top != nullptr)
                top->centreWithSize (top->getWidth(), top->getHeight());
        });
    }

    void resized() override
    {
        controls.setTransform (AffineTransform::scale (zoom));
        controls.setBounds (0, editorSize.y, panelWidth(), stripHeight);
        layoutControls();
    }

private:
    static constexpr int stripHeight = 92;

    int panelWidth() const { return jmax (824, editorSize.x); }

    // The largest size, in percent, whose window fits the main screen, leaving room
    // for the title bar and the taskbar or dock. The display's area is in pixels of
    // its own, so the desktop's scale turns it into the units the window is sized in.
    int largestFit() const
    {
        const auto* display = Desktop::getInstance().getDisplays().getPrimaryDisplay();
        if (display == nullptr)
            return 100;
        const auto area = display->userArea.toFloat() / (float) display->scale;
        const auto fits = jmin (area.getWidth() / (float) panelWidth(),
                                (area.getHeight() - 80.0f) / (float) (editorSize.y + stripHeight));
        return chooseScale (jmax (1, (int) (100.0f * fits)));
    }

    // The panel at the chosen size: the editor and the controls scale together.
    void fitScale()
    {
        const ScopedValueSetter<bool> chosenHere (following, false);
        zoom = (float) player.scale / 100.0f;
        const auto height = roundToInt ((float) editorSize.y * zoom);
        if (editor)
            editor->setBounds (0, 0, roundToInt ((float) editorSize.x * zoom), height);
        fitWindow (height);
    }

    void fitWindow (int editorHeight)
    {
        scale.setSelectedId (player.scale, dontSendNotification);
        if (scale.getSelectedId() != player.scale)
            scale.setText ("Size " + String (player.scale) + "%", dontSendNotification);
        setSize (roundToInt ((float) panelWidth() * zoom), editorHeight + roundToInt ((float) stripHeight * zoom));
        resized();
    }

    // The controls are laid out at 100% in their own space, which is drawn at the zoom.
    void layoutControls()
    {
        auto area = controls.getLocalBounds();
        auto row = area.removeFromBottom (52).reduced (16, 10);
        auto driverRow = area.removeFromBottom (40).reduced (16, 6);
        driverLabel.setBounds (driverRow.removeFromLeft (112));
        driver.setBounds (driverRow.removeFromLeft (300));
        scale.setBounds (driverRow.removeFromRight (120));
        levels.setBounds (driverRow.reduced (12, 0));
        action.setBounds (row.removeFromRight (84));
        row.removeFromRight (10);
        buffer.setBounds (row.removeFromRight (134));
        row.removeFromRight (10);
        input.setBounds (row.removeFromRight (108));
        info.setBounds (row.reduced (4, 0));
    }

    // The installed drivers, with the one in use selected, without reopening anything.
    void showDrivers()
    {
        driver.clear (dontSendNotification);
        const auto installed = player.drivers();
        for (int i = 0; i < installed.size(); ++i)
            driver.addItem (installed[i], i + 1);
        const auto at = installed.indexOf (player.driver);
        if (at >= 0)
            driver.setSelectedId (at + 1, dontSendNotification);
    }

    void timerCallback() override
    {
        info.setText (player.status(), dontSendNotification);
        levels.setText (player.activity(), dontSendNotification);
        if (! player.device->isPlaying())
        {
            failed = true;
            action.setButtonText ("Retry");
            buffer.setEnabled (false);
            stopTimer();
        }
    }

    Player& player;
    std::unique_ptr<AudioProcessorEditor> editor;
    Point<int> editorSize { 824, 324 }; // At 100%, as the plug-in opens it.
    float zoom = 1.0f;
    bool following = false; // Whether a new editor size is the player's doing.
    Component controls;
    Label info;
    Label driverLabel;
    Label levels;
    ComboBox input, buffer, driver, scale;
    TextButton action;
    bool failed = false;
};

class Window final : public DocumentWindow
{
public:
    explicit Window (Panel* panel)
        : DocumentWindow ("Centish Live", Colour (0xff202822), minimiseButton | closeButton)
    {
        setUsingNativeTitleBar (true);
       #if JUCE_LINUX
        const auto icon = ImageFileFormat::loadFrom (sibling ("centish.png"));
        if (auto* peer = getPeer(); peer != nullptr && icon.isValid())
            peer->setIcon (icon);
       #endif
        setContentOwned (panel, true); // The window follows the panel when the size changes.
        centreWithSize (getWidth(), getHeight());
        setVisible (true);
    }

    void closeButtonPressed() override { JUCEApplication::getInstance()->systemRequestedQuit(); }
};

class LiveApp final : public JUCEApplication
{
public:
    const String getApplicationName() override { return "Centish Live"; }
    const String getApplicationVersion() override { return "0.1.0"; }
    bool moreThanOneInstanceAllowed() override { return getCommandLineParameters().trim() == "--check"; }

    void initialise (const String& args) override
    {
       #if JUCE_WINDOWS
        // The ANGLE child window can stay blank on Windows. Select Soundor's
        // software editor before loading the plug-in, just for this process.
        if (SystemStats::getEnvironmentVariable ("SOUNDOR_RENDERER", {}).isEmpty())
            _putenv_s ("SOUNDOR_RENDERER", "cpu");
       #endif
        player = std::make_unique<Player>();
        const auto error = player->load();
        if (args.trim() == "--check")
        {
            const auto result = error.isEmpty() ? player->check() : "FAIL: " + error;
            const auto written = sibling ("Centish Live check.log").replaceWithText (result);
            setApplicationReturnValue (! written || result.startsWith ("FAIL") ? 1 : 0);
            quit();
            return;
        }
        if (error.isNotEmpty())
        {
            NativeMessageBox::showMessageBoxAsync (MessageBoxIconType::WarningIcon, "Centish Live",
                error, nullptr, ModalCallbackFunction::create ([] (int) { JUCEApplication::quit(); }));
            return;
        }
        player->restore (settingsFile());
        auto* panel = new Panel (*player);
        window = std::make_unique<Window> (panel);
        panel->refit();
        panel->recentre();
        panel->open (player->bufferSize);
    }

    void anotherInstanceStarted (const String&) override
    {
        if (window)
            window->toFront (true);
    }

    void shutdown() override
    {
        // Only the interactive instance may overwrite the user's settings.
        if (window)
        {
            window.reset(); // Stops the audio and closes the editor before serialization.
            if (! player->save (settingsFile()))
                Logger::writeToLog ("Could not save " + settingsFile().getFullPathName());
        }
        player.reset();
    }

private:
    std::unique_ptr<Player> player;
    std::unique_ptr<Window> window;
};

START_JUCE_APPLICATION (LiveApp)
