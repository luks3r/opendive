#import <Foundation/Foundation.h>
#import <ScreenCaptureKit/ScreenCaptureKit.h>
#import <CoreMedia/CoreMedia.h>
#import <CoreImage/CoreImage.h>
#import <ImageIO/ImageIO.h>
#include <unistd.h>

// All timing, including gaps in system sound, uses the host clock. Only the
// active voice session owns a stream. No movie files or microphone capture.
static double nowSeconds(void) {
    return CMTimeGetSeconds(CMClockGetTime(CMClockGetHostTimeClock()));
}

API_AVAILABLE(macos(14.0))
@interface MimiMemory : NSObject <SCStreamOutput, SCStreamDelegate>
@property(nonatomic,strong) SCStream *stream;
@property(nonatomic,strong) CIContext *context;
@property(nonatomic,strong) NSMutableArray *pictures;
@property(nonatomic,strong) NSMutableArray *sound;
@property(nonatomic) double began;
@property(nonatomic) int seconds;
@property(nonatomic) int state;
@end

@implementation MimiMemory
- (void)stream:(SCStream *)stream didStopWithError:(NSError *)error {
    @synchronized(self) {
        self.state = -1;
        [self.pictures removeAllObjects];
        [self.sound removeAllObjects];
    }
}
- (void)stream:(SCStream *)stream didOutputSampleBuffer:(CMSampleBufferRef)sample
        ofType:(SCStreamOutputType)type {
    @autoreleasepool {
        if (!CMSampleBufferIsValid(sample) || !CMSampleBufferDataIsReady(sample)) return;
        double t = CMTimeGetSeconds(CMSampleBufferGetPresentationTimeStamp(sample));
        if (!isfinite(t)) return;
        NSData *bytes = nil;
        BOOL video = type == SCStreamOutputTypeScreen;
        if (video) {
            CVImageBufferRef buffer = CMSampleBufferGetImageBuffer(sample);
            if (!buffer) return;
            NSArray *attachments = (__bridge NSArray *)CMSampleBufferGetSampleAttachmentsArray(sample, false);
            if ([attachments.firstObject[SCStreamFrameInfoStatus] integerValue] != SCFrameStatusComplete) return;
            CGColorSpaceRef space = CGColorSpaceCreateWithName(kCGColorSpaceSRGB);
            bytes = [self.context JPEGRepresentationOfImage:[CIImage imageWithCVImageBuffer:buffer]
                colorSpace:space options:@{(id)kCGImageDestinationLossyCompressionQuality:@0.76}];
            CGColorSpaceRelease(space);
            if (bytes.length > 512*1024) return;
        } else {
            const AudioStreamBasicDescription *format = CMAudioFormatDescriptionGetStreamBasicDescription(
                CMSampleBufferGetFormatDescription(sample));
            if (!format || format->mSampleRate != 16000 || format->mChannelsPerFrame != 1 ||
                !(format->mFormatFlags & kAudioFormatFlagIsFloat) || format->mBitsPerChannel != 32) return;
            CMBlockBufferRef block = CMSampleBufferGetDataBuffer(sample);
            if (!block) return;
            size_t length = CMBlockBufferGetDataLength(block);
            if (!length || length > 64000 || length % 4) return;
            NSMutableData *pcm = [NSMutableData dataWithLength:length];
            if (CMBlockBufferCopyDataBytes(block,0,length,pcm.mutableBytes)) return;
            bytes = pcm;
        }
        if (!bytes.length) return;
        @synchronized(self) {
            if (self.state < 0) return;
            NSMutableArray *rows = video ? self.pictures : self.sound;
            [rows addObject:@[@(t),bytes]];
            while (rows.count > (video ? 44 : 5000) ||
                   (rows.count && [rows.firstObject[0] doubleValue] < t-self.seconds-(video ? 0 : 1)))
                [rows removeObjectAtIndex:0];
        }
    }
}
@end

static MimiMemory *current API_AVAILABLE(macos(14.0));
void mimi_end(void) {
    if (@available(macOS 14.0,*)) {
        MimiMemory *m = current;
        current = nil;
        if (!m) return;
        SCStream *stream;
        @synchronized(m) {
            m.state = -1;
            [m.sound removeAllObjects];
            [m.pictures removeAllObjects];
            stream = m.stream;
            m.stream = nil;
        }
        [stream stopCaptureWithCompletionHandler:nil];
    }
}

void mimi_begin(uint32_t displayID, int seconds) {
    if (@available(macOS 14.0,*)) {
        mimi_end();
        if (seconds != 1 && seconds != 10 && seconds != 20) return;
        MimiMemory *m = current = [MimiMemory new];
        m.seconds = seconds;
        m.pictures = [NSMutableArray new];
        m.sound = [NSMutableArray new];
        [SCShareableContent getShareableContentExcludingDesktopWindows:NO onScreenWindowsOnly:YES
            completionHandler:^(SCShareableContent *content, NSError *error) {
                SCDisplay *display = nil;
                for (SCDisplay *d in content.displays) if (d.displayID == displayID) display = d;
                NSMutableArray *excluded = [NSMutableArray new];
                for (SCRunningApplication *app in content.applications)
                    if (app.processID == getpid()) [excluded addObject:app];
                @synchronized(m) {
                    if (m.state < 0) return;
                    if (!display || !display.width || error) { m.state = -1; return; }
                    SCContentFilter *filter = [[SCContentFilter alloc] initWithDisplay:display
                        excludingApplications:excluded exceptingWindows:@[]];
                    SCStreamConfiguration *cfg = [SCStreamConfiguration new];
                    cfg.width = seconds == 1 ? 1440 : 768;
                    cfg.height = MAX(2, 2 * lround(0.5 * cfg.width * display.height / display.width));
                    cfg.minimumFrameInterval = CMTimeMake(1, seconds == 1 ? 5 : 2);
                    cfg.showsCursor = NO;
                    cfg.capturesAudio = YES;
                    cfg.excludesCurrentProcessAudio = YES;
                    cfg.sampleRate = 16000;
                    cfg.channelCount = 1;
                    m.context = [CIContext contextWithOptions:@{kCIContextCacheIntermediates:@NO}];
                    m.stream = [[SCStream alloc] initWithFilter:filter configuration:cfg delegate:m];
                    dispatch_queue_t q = dispatch_queue_create("mimi.observation", DISPATCH_QUEUE_SERIAL);
                    if (![m.stream addStreamOutput:m type:SCStreamOutputTypeScreen sampleHandlerQueue:q error:NULL] ||
                        ![m.stream addStreamOutput:m type:SCStreamOutputTypeAudio sampleHandlerQueue:q error:NULL]) {
                        m.state = -1; return;
                    }
                    m.began = nowSeconds();
                    SCStream *running = m.stream;
                    [running startCaptureWithCompletionHandler:^(NSError *failure) {
                        @synchronized(m) {
                            if (m.state >= 0) {
                                m.state = failure ? -1 : 1;
                                return;
                            }
                        }
                        [running stopCaptureWithCompletionHandler:nil];
                    }];
                }
            }];
    }
}

int mimi_state(void) {
    if (@available(macOS 14.0,*)) {
        MimiMemory *m = current;
        if (!m) return -1;
        @synchronized(m) {
            double cutoff = nowSeconds()-m.seconds;
            while (m.pictures.count > (m.seconds == 1 ? 1 : 0) && [m.pictures.firstObject[0] doubleValue] < cutoff)
                [m.pictures removeObjectAtIndex:0];
            while (m.sound.count && [m.sound.firstObject[0] doubleValue] < cutoff-1)
                [m.sound removeObjectAtIndex:0];
            return m.state;
        }
    }
    return -1;
}

// Preserve every frame until the agent selects a time interval.
// Zero-fill missing sound rather than shifting later words to earlier frames.
void *mimi_recent(size_t *length) {
    *length = 0;
    if (@available(macOS 14.0,*)) {
        @autoreleasepool {
            MimiMemory *m = current;
            if (!m) return NULL;
            NSArray *pictures, *sound;
            double end = nowSeconds(), start = MAX(m.began,end-m.seconds);
            @synchronized(m) {
                if (m.state != 1 || start >= end) return NULL;
                pictures = m.pictures.copy;
                sound = m.sound.copy;
            }
            NSMutableArray *frames = [NSMutableArray new];
            NSUInteger first = 0;
            while (first < pictures.count && [pictures[first][0] doubleValue] < start) first++;
            // ScreenCaptureKit does not emit another complete frame for a static display.
            if (m.seconds == 1 && first && first == pictures.count) first--;
            for (NSUInteger i=first; i<pictures.count; i++) {
                NSArray *row = pictures[i];
                if ([row[0] doubleValue] > end) continue;
                [frames addObject:@{@"age":@(end-[row[0] doubleValue]),
                    @"image":[@"data:image/jpeg;base64," stringByAppendingString:[row[1] base64EncodedStringWithOptions:0]]}];
            }
            NSMutableData *pcm = [NSMutableData dataWithLength:4*lround((end-start)*16000)];
            NSMutableArray *ranges = [NSMutableArray new];
            for (NSArray *row in sound) {
                long offset = 4*lround(([row[0] doubleValue]-start)*16000);
                NSData *data = row[1];
                long skip = MAX(0,-offset);
                if (skip >= (long)data.length || offset >= (long)pcm.length) continue;
                offset += skip;
                long length = MIN(data.length-skip,pcm.length-offset);
                memcpy((char *)pcm.mutableBytes+offset,(const char *)data.bytes+skip,length);
                NSMutableArray *last = ranges.lastObject;
                if (last && [last[1] longValue] >= offset/4)
                    last[1] = @(MAX([last[1] longValue],(offset+length)/4));
                else [ranges addObject:[@[@(offset/4), @((offset+length)/4)] mutableCopy]];
            }
            NSData *json = [NSJSONSerialization dataWithJSONObject:@{@"frames":frames,
                @"seconds":@(end-start), @"ranges":ranges, @"audio":ranges.count ? [pcm base64EncodedStringWithOptions:0] : @""}
                options:0 error:NULL];
            void *result = malloc(json.length);
            if (result) { memcpy(result,json.bytes,json.length); *length = json.length; }
            return result;
        }
    }
    return NULL;
}
