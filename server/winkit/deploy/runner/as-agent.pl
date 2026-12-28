#!/usr/bin/perl
# Runs one child process of the daemon with only the rights that child needs.
#
#   as-agent.pl docker  <uid> <paths> cmd args...   keeps root, to reach the Docker socket
#   as-agent.pl agent   <uid> <paths> cmd args...   drops root and every group for good, then
#                                                   limits files to system folders plus <paths>
#
# The daemon holds the Docker socket, which is root on the host, and the key
# vault. An agent's shell must have neither. <paths> is colon-separated.
use strict; use warnings; use POSIX ();
my ($mode, $uid, $paths, @cmd) = @ARGV;
die "as-agent: bad call\n" unless defined $paths && @cmd && $uid =~ /^[1-9]\d*$/ && $mode =~ /^(docker|agent)$/;
$> = 0; die "as-agent: not started by the daemon\n" if $>;
if ($mode eq 'docker') { $) = "0 0"; $( = 0; $< = 0; exec { $cmd[0] } @cmd or exit 127; }

$) = "$uid $uid"; $( = $uid; $< = $> = $uid; # groups, then gid, then real+effective+saved uid
{ no warnings; $> = 0; }
die "as-agent: could still become root\n" if $> == 0 || $< != $uid || $( =~ /\b0\b/ || $) !~ /^$uid( $uid)*$/;

# Landlock: x86_64 and arm64 share these numbers.
sub ll { my $r = syscall($_[0], @_[1 .. $#_]); return $r }
my $abi = ll(444, 0, 0, 1);
if ($abi > 0) {
  my $all = $abi >= 3 ? 0x7fff : $abi == 2 ? 0x3fff : 0x1fff;   # every file right this kernel knows
  my $read = 0x1 | 0x4 | 0x8;                                    # execute, read file, list folder
  my $file = $all & (0x1 | 0x2 | 0x4 | 0x4000);                  # rights that apply to a plain file
  my $attr = pack('Q', $all);
  my $rules = ll(444, $attr, 8, 0);
  die "as-agent: landlock ruleset failed\n" if $rules < 0;
  my $allow = sub {
    my ($path, $rights) = @_;
    sysopen(my $fh, $path, 0x200000 | 0x80000) or return;        # O_PATH | O_CLOEXEC
    $rights &= $file unless -d $path;
    my $rule = pack('Ql', $rights, fileno $fh);
    ll(445, $rules, 1, $rule, 0) == 0 or die "as-agent: landlock rule failed for $path\n";
  };
  $allow->($_, $read) for qw(/usr /bin /sbin /lib /lib64 /etc /opt /sys /var /proc);
  $allow->($_, $all) for '/dev', '/tmp', '/home/winkit', grep { length } split /:/, $paths;
  syscall((POSIX::uname())[4] eq 'aarch64' ? 167 : 157, 38, 1, 0, 0, 0); # prctl: no_new_privs
  ll(446, $rules, 0) == 0 or die "as-agent: landlock did not apply\n";
}
exec { $cmd[0] } @cmd or exit 127;
